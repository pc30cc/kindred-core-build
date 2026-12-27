/**
 * The look of the rating's five steps, as the workspace chose it, in all six
 * templates (docs/visitor-widget/P6.md §6.5): stars, faces or numbers, drawn
 * by runtime-menu.js inside the template's own card; "as the template" leaves
 * the template's own. Whatever the look, the scale is 1 to 5, the buttons keep
 * Core's hook, each has the step's name in the visitor's language, and one
 * closing is asked about and rated once.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { click, flush, typeInto, type ApiAnswer, type Dict, type Harness } from '../coreFeaturesHarness';
import { CONTROL_WORDS } from '../../../../shared/widgetControlsWords';
import { CID, SIX, THREAD, active, chat, closedLine, controls, csat, fresh, languageOf, partIsIn, posted, styled, type ChatOptions, type Template } from './chatControls';

beforeEach(() => { vi.useRealTimers(); fresh(); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const LOOKS = ['stars', 'faces', 'numbers'] as const;
/** The template's own row, each by its own class. */
const OWN = { default: '.wy-stars', t1: '.stars', t2: '.faces, .cf' };
const DIGITS = { fa: '۱۲۳۴۵', en: '12345', tr: '12345' };

const card = (h: Harness) => h.q('[data-csat]')!;
const steps = (h: Harness) => Array.from(h.shadow.querySelectorAll<HTMLButtonElement>('[data-csat] [data-csat-rate]'));
const names = (h: Harness) => steps(h).map((b) => b.getAttribute('aria-label'));
const reads = (h: Harness) => h.fetches.filter((u) => u.includes(`/conversations/${CID}/csat?`)).length;
const rated = (score: number): ApiAnswer => ({ body: { ok: true, rating: { score, comment: null, rated_at: new Date().toISOString() } } });
/** An ended chat on screen; `answer` is what POST …/csat gets, `srv` more of what GET …/csat says. */
const ended = (t: Template, on: Dict | null, { answer, srv, route, ...opts }: ChatOptions & { answer?: ApiAnswer | Promise<ApiAnswer>; srv?: Dict } = {}) => chat(t, {
  on, messages: [...THREAD, closedLine()],
  conversations: [{ id: CID, status: 'closed', operatorName: 'سارا', operatorOnline: true, unreadCount: 1, unreadReplies: 1 }],
  route: (url, init) => route?.(url, init) ?? (url.includes('/csat') ? (init?.method === 'POST' ? answer ?? rated(4) : { body: csat(srv) }) : undefined),
  ...opts,
});

describe.each(SIX)('$id', (t) => {
  const W = CONTROL_WORDS[t.locale];

  it('"as the template" is the template\'s own row, with the module in or not', async () => {
    for (const on of [null, { menu: true, end: true }]) {
      fresh();
      const h = await ended(t, on);
      expect(partIsIn()).toBe(!!on);
      expect(card(h).querySelector('.gs-rate')).toBeNull();
      expect(card(h).querySelector(OWN[t.renderer])).not.toBeNull();
      expect(steps(h)).toHaveLength(5);
    }
  });

  for (const look of LOOKS) {
    it(`${look}: in the template's card, every step a button named in the visitor's language`, async () => {
      const own = names(await ended(t, null));
      expect(new Set(own).size).toBe(5);
      if (t.locale === 'fa') expect(own).toEqual(['خیلی بد', 'بد', 'معمولی', 'خوب', 'عالی']);
      fresh();
      const h = await ended(t, { rating: look });
      const row = card(h).querySelector('.gs-rate')!;
      expect(row.getAttribute('data-rate-style')).toBe(look);
      expect(row.getAttribute('role')).toBe('group');
      expect(card(h).querySelector(OWN[t.renderer])).toBeNull();
      expect(steps(h).map((b) => [b.dataset.csatRate, b.type, b.getAttribute('aria-pressed'), b.disabled])).toEqual([1, 2, 3, 4, 5].map((n) => [String(n), 'button', 'false', false]));
      expect(steps(h).every((b) => row.contains(b))).toBe(true);
      const digits = [...DIGITS[t.locale]];
      expect(names(h)).toEqual(look === 'numbers' ? own.map((name, i) => W.scaleItem.replace('{n}', digits[i]).replace('{name}', name!)) : own);
      // What is seen: one star five times, five faces, or the visitor's own digits with what the ends mean.
      expect(new Set(steps(h).map((b) => b.innerHTML)).size).toBe(look === 'stars' ? 1 : 5);
      expect(steps(h).map((b) => b.textContent)).toEqual(look === 'numbers' ? digits : ['', '', '', '', '']);
      const ends = row.querySelector('p');
      expect(ends ? [...ends.children].map((el) => el.textContent) : null).toEqual(look === 'numbers' ? [own[0], own[4]] : null);
      if (ends) expect(ends.getAttribute('aria-hidden')).toBe('true'); // (said by every step already)
      expect([...row.querySelectorAll('svg')].every((s) => s.getAttribute('aria-hidden') === 'true')).toBe(true);
    });

    it(`${look}: a pick stays where it is, the same request as ever, then the answer given and nothing to press`, async () => {
      let answer: (a: ApiAnswer) => void = () => {};
      const h = await ended(t, { rating: look }, { settle: true, answer: new Promise<ApiAnswer>((r) => { answer = r; }) });
      const [, second, , fourth] = steps(h);
      const word = fourth.getAttribute('aria-label')!.split(': ').pop()!;
      click(second);
      fourth.focus();
      click(fourth.firstElementChild); // (the mark in it)
      expect(steps(h).map((b) => b.getAttribute('aria-pressed'))).toEqual(['false', 'false', 'false', 'true', 'false']);
      expect(active(h)).toBe(fourth);
      typeInto(h.q<HTMLTextAreaElement>('[data-csat-comment]')!, 'ممنون');
      click(h.q('[data-csat-submit]'));
      await flush(5);
      expect(posted(h, 'csat')).toEqual([{ workspace_id: 'ws-test', closed_id: 'cl1', rating: 4, comment: 'ممنون' }]);
      // On its way: the same row, nothing to press twice.
      expect(steps(h).map((b) => b.disabled)).toEqual([true, true, true, true, true]);
      expect(steps(h)[3].getAttribute('aria-pressed')).toBe('true');
      answer(rated(4));
      await flush(10);
      expect(steps(h)).toEqual([]);
      const row = card(h).querySelector('.gs-rate')!;
      expect(row.getAttribute('aria-hidden')).toBe('true');
      expect([...row.children].map((el) => [el.tagName, el.classList.contains('on')]))
        .toEqual([1, 2, 3, 4, 5].map((n) => ['I', look === 'stars' ? n <= 4 : n === 4]));
      expect(card(h).querySelector('[role="status"]')!.textContent).toContain(word);
      expect(active(h)).toBe(card(h));
    });
  }

  it('one closing is rated once: opened again, or on another page, the answer stands', async () => {
    let score: Dict | null = null;
    const h = await ended(t, { rating: 'faces' }, {
      route: (url, init) => {
        if (!url.includes('/csat')) return undefined;
        if (init?.method === 'POST') { score = { score: 2, comment: null, rated_at: new Date().toISOString() }; return { body: { ok: true, rating: score } }; }
        return { body: csat({ rateable: !score, rating: score }) };
      },
    });
    expect(reads(h)).toBe(1);
    click(steps(h)[1]);
    click(h.q('[data-csat-submit]'));
    click(h.q('[data-csat-submit]'));
    await flush(10);
    h.runtime.close();
    h.runtime.open();
    await flush(20);
    expect(reads(h)).toBe(2);
    expect(steps(h)).toEqual([]);
    expect(h.q('[data-csat-submit]')).toBeNull();
    expect(posted(h, 'csat')).toHaveLength(1);
    fresh();
    const next = await ended(t, { rating: 'numbers' }, { srv: { rateable: false, rating: score } });
    expect(steps(next)).toEqual([]);
    expect([...card(next).querySelectorAll('.gs-rate > i')].map((el) => el.classList.contains('on'))).toEqual([false, true, false, false, false]);
  });

  it('the module not in: the template\'s own row, not an empty card', async () => {
    const h = await ended(t, { rating: 'numbers' }, { menu: 'fail' });
    await styled(h);
    expect(card(h).querySelector('.gs-rate')).toBeNull();
    expect(card(h).querySelector(OWN[t.renderer])).not.toBeNull();
    click(steps(h)[2]);
    click(h.q('[data-csat-submit]'));
    await flush(10);
    expect(posted(h, 'csat')).toMatchObject([{ rating: 3 }]);
  });

  it('speaks the language the visitor picked', async () => {
    const h = await ended(t, { rating: 'numbers' }, {
      languages: true,
      route: (url) => (url.includes('/api/widget/config?')
        ? { body: { enabled: true, locale: 'tr', language: languageOf('tr'), modules: { lang: 'https://cdn.test/widget/runtime-lang.12345678.js' }, ...controls('tr', { rating: 'numbers' }), features: { chat: true, knowledgeBase: true } } }
        : undefined),
    });
    h.runtime.__test.language!.pick('tr');
    await flush(40);
    h.runtime.setTab('chat');
    await flush(20);
    const [first] = names(h);
    expect(first).toMatch(/^5 üzerinden 1: \S/);
    expect(first).toBe(CONTROL_WORDS.tr.scaleItem.replace('{n}', '1').replace('{name}', card(h).querySelector('.gs-rate p span')!.textContent!));
  });
});
