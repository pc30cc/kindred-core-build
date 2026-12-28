/**
 * The line about the team's answer as visitors read it (docs/visitor-widget/
 * P1.md §5, P2C.md §3): the owner's own text, else the measured time, else
 * what is known about the team right now (online, when it is back, or
 * nothing); never a time nobody measured. The chosen department's pace where
 * it has its own. With the SHIPPED runtime.js and renderers
 * (coreFeaturesHarness.ts).
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { boot, click, flush, resetWindow, type BootOptions, type Harness } from './coreFeaturesHarness';
import { replyEstimateFor } from '../../../shared/replyEstimate';

beforeEach(() => { vi.useRealTimers(); resetWindow(); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const ONLINE = { availability: { state: 'online', offline_mode: 'contact_fallback', live_chat_enabled: true } };
const RENDERERS = ['default', 't1', 't2'] as const;
const again = () => { resetWindow(); vi.restoreAllMocks(); };
const start = async (renderer: BootOptions['renderer'], config: Record<string, unknown>, opts: BootOptions = {}) => {
  const h = boot({ renderer, ...opts, config: { ...ONLINE, ...config } });
  await flush(20);
  return h;
};
const line = (config: Record<string, unknown>) => start('default', config);
const speaks = (locale: string) => ({ locale, widgetLanguage: locale });
/** What home and then the chat say. */
async function said(h: Harness) {
  const home = h.body.textContent!;
  h.runtime.setTab('chat');
  await flush(20);
  return { home, thread: h.panel.textContent! };
}
const FEW = /چند دقیقه|few minutes|birkaç dakika/i;

describe('every template says the same pace, on home and in the empty chat', () => {
  for (const renderer of RENDERERS) {
    it(renderer, async () => {
      for (const [locale, words] of [['fa', 'معمولاً در حدود ۳۰ دقیقه پاسخ می‌دهیم'], ['en', 'Usually replies in about 30 minutes']]) {
        again();
        const { home, thread } = await said(await start(renderer, { ...speaks(locale), replyEstimate: { minutes: 30 } }));
        // t2's home names no pace of its own while a thread can be opened; none may promise the old one.
        if (renderer !== 't2') expect(home).toContain(words);
        expect(thread).toContain(words);
        for (const text of [home, thread]) expect(text).not.toMatch(FEW);
      }
    });

    it(`${renderer}: the owner's own text wins`, async () => {
      const h = await start(renderer, { replyEstimate: { minutes: 30 }, replyTimeText: 'تا یک روز کاری' });
      const { thread } = await said(h);
      expect(thread).toContain('تا یک روز کاری');
      expect(thread).not.toContain('۳۰');
    });

    it(`${renderer}: nothing measured: the online word, and no time`, async () => {
      for (const [locale, online] of [['fa', 'آنلاین'], ['en', 'online'], ['tr', 'çevrimiçi']]) {
        again();
        const { home, thread } = await said(await start(renderer, speaks(locale)));
        for (const text of [home, thread]) {
          expect(text.toLocaleLowerCase(locale), locale).toContain(online);
          expect(text).not.toMatch(FEW);
          expect(text).not.toContain('homeReply');
        }
      }
    });

    it(`${renderer}: the owner's online word is the one said`, async () => {
      const labels = { online: 'در خدمتیم', own: { online: 'در خدمتیم' } };
      const { home, thread } = await said(await start(renderer, { availability: { ...ONLINE.availability, labels } }));
      expect(home).toContain('در خدمتیم');
      expect(thread).toContain('در خدمتیم');
    });
  }

  it('default: only a measured line, or a return time, changes home\'s header', async () => {
    const head = (h: Harness) => h.q('.wy-head-home')!.className;
    expect(head(await line({}))).toBe('wy-head wy-head-home');
    again();
    expect(head(await line({ replyEstimate: { minutes: 30 } }))).toBe('wy-head wy-head-home has-pace');
    again();
    const next = new Date(Date.now() + 3 * 3600_000).toISOString();
    expect(head(await line({ availability: { state: 'offline', offline_mode: 'capture_message', next_open_at: next } }))).toBe('wy-head wy-head-home has-pace');
  });
});

describe('the reply-time line', () => {
  it.each([
    ['fa', 10, 'معمولاً در حدود ۱۰ دقیقه پاسخ می‌دهیم'],
    ['fa', 60, 'معمولاً در حدود یک ساعت پاسخ می‌دهیم'],
    ['en', 5, 'Usually replies in about 5 minutes'],
    ['en', 60, 'Usually replies in about an hour'],
    ['tr', 30, 'Genellikle yaklaşık 30 dakikada yanıtlıyoruz'],
  ])('%s, %i minutes', async (locale, minutes, words) => {
    const h = await line({ ...speaks(locale), replyEstimate: { minutes } });
    expect(h.body.textContent).toContain(words);
  });

  it.each([['fa', 'ما آنلاین هستیم'], ['en', "We're online"], ['tr', 'Çevrimiçiyiz']])('%s, without an estimate: the team is online, and nothing more', async (locale, words) => {
    const h = await line(speaks(locale));
    expect(h.q('.wy-head-home .wy-head-sub')!.textContent).toBe(words);
  });

  it('the owner\'s own text wins, an emptied one too', async () => {
    const own = await line({ replyEstimate: { minutes: 10 }, replyTimeText: 'تا یک روز کاری' });
    expect(own.body.textContent).toContain('تا یک روز کاری');
    expect(own.body.textContent).not.toContain('۱۰');
    again();
    const none = await line({ replyEstimate: { minutes: 10 }, replyTimeText: '' });
    expect(none.q('.wy-head-home .wy-head-sub')).toBeNull();
    expect(none.body.textContent).not.toMatch(/پاسخ می‌دهیم/);
  });

  it('the chosen department\'s own pace, by the rule of shared/replyEstimate.ts', async () => {
    const estimate = { minutes: 10, departments: { fast: 5, slow: 0 } };
    const caps = { chat: true, audio: true, video: true };
    const visible = ['fast', 'slow', 'other', 'constructor'].map((id) => ({ id, name: id, caps, online: true, offline_mode: 'allow' }));
    for (const id of visible.map((d) => d.id)) {
      again();
      const h = await start('default', { ...speaks('en'), replyEstimate: estimate }, {
        api: (u) => (u.includes('/api/widget/departments/visible') ? { body: { mode: 'multi', visible_departments: visible } } : undefined),
      });
      expect(h.body.textContent).toContain('Usually replies in about 10 minutes');
      h.runtime.setTab('chat');
      await flush(20);
      click(h.q(`[data-dept-id="${id}"]`));
      await flush(20);
      const n = replyEstimateFor(estimate, id);
      // Nothing measured for this one: the header goes from the workspace's
      // time to the online word, never to an empty line.
      expect(h.q('.wy-head-chat .wy-head-sub')!.textContent, id).toBe(n ? `Usually replies in about ${n} minutes` : "We're online");
      expect((h.env().t as (k: string) => string)('homeReplyFast'), id).toBe(n ? `Usually replies in about ${n} minutes` : '');
    }
    expect(replyEstimateFor(estimate, 'slow')).toBeNull();
  });

  it('a department with a measured time, then one without: the header follows both ways', async () => {
    const visible = ['fast', 'slow'].map((id) => ({ id, name: id, online: true }));
    const h = await start('default', { ...speaks('en'), replyEstimate: { minutes: 10, departments: { fast: 5, slow: 0 } } }, {
      api: (u) => (u.includes('/api/widget/departments/visible') ? { body: { mode: 'multi', visible_departments: visible } } : undefined),
    });
    h.runtime.setTab('chat');
    await flush(20);
    const sub = () => h.q('.wy-head-chat .wy-head-sub')!.textContent;
    const pick = async (id: string) => {
      (window as unknown as { __gs_departments: { select: (id: string) => void } }).__gs_departments.select(id);
      await flush(5);
      return sub();
    };
    expect(await pick('fast')).toBe('Usually replies in about 5 minutes');
    expect(await pick('slow')).toBe("We're online");
    expect(await pick('fast')).toBe('Usually replies in about 5 minutes');
  });
});

describe('away: when the team is back, as every template says it', () => {
  // Friday 2026-12-25, 06:00 UTC: 09:30 in Tehran.
  const NOW = new Date(Date.UTC(2026, 11, 25, 6, 0));
  const away = (next_open_at: string | null, more = {}) => ({ availability: { state: 'offline', offline_mode: 'capture_message', live_chat_enabled: true, next_open_at, ...more } });
  /** A time of the clock of this machine (the visitor's), `days` on. */
  const local = (days: number, h: number) => new Date(2026, 11, 25 + days, h, 0).toISOString();
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: NOW }); });

  it.each([
    ['later today', '2026-12-25T08:30:00Z', 'از ۱۲:۰۰ پاسخ می‌دهیم'],
    ['tomorrow, by Tehran\'s day', '2026-12-25T21:00:00Z', 'از شنبه ۰:۳۰ پاسخ می‌دهیم'],
    ['another day', '2026-12-28T05:30:00Z', 'از دوشنبه ۹:۰۰ پاسخ می‌دهیم'],
    ['past a week, a date', '2027-01-05T05:30:00Z', 'از ۱۵ دی ساعت ۹:۰۰ پاسخ می‌دهیم'],
  ])('default, Persian in Tehran time: %s', async (_name, next, words) => {
    const h = await start('default', away(next), {
      conversations: [{ id: 'c1' }], history: { c1: [{ id: 'm1', role: 'visitor', sender_type: 'visitor', text: 'x', time: NOW.toISOString() }] },
    });
    h.runtime.setTab('home');
    await flush(20);
    expect(h.q('.wy-head-home .wy-head-sub')!.textContent).toBe(words);
    // (A thread's header; without one the leave-a-message form is there.)
    h.runtime.__test.openConversation('c1');
    await flush(20);
    expect(h.q('.wy-head-chat .wy-sub-off')!.textContent).toBe(words);
  });

  it('default, English and Turkish in the visitor\'s own time', async () => {
    const sub = async (locale: string, next: string) => {
      again();
      return (await line({ ...speaks(locale), calendar: 'gregorian', ...away(next) })).q('.wy-head-home .wy-head-sub')!.textContent!.replace(/\u202f/g, ' ');
    };
    expect(await sub('en', local(3, 9))).toBe('We reply from Monday 9:00 AM');
    expect(await sub('en', local(11, 9))).toBe('We reply from January 5 at 9:00 AM');
    expect(await sub('tr', local(3, 9))).toBe('Pazartesi 09:00 itibarıyla yanıtlıyoruz');
  });

  it.each(RENDERERS)('%s: a time to come is said on home and in the chat, once; none, or a passed one, is no time', async (renderer) => {
    for (const [locale, plain, back] of [['fa', 'به‌محض بازگشت', /از .{0,20}۹.{0,10}پاسخ می‌دهیم/g], ['en', "as soon as we're back", /we reply from [^·]*?9/gi]] as Array<[string, string, RegExp]>) {
      const next = locale === 'fa' ? '2026-12-26T05:30:00Z' : local(1, 9);
      again();
      const h = await start(renderer, { ...speaks(locale), ...away(next) });
      expect(h.body.textContent!.match(back), `${renderer} ${locale}`).toHaveLength(1);
      expect(h.body.textContent).not.toMatch(FEW);
      for (const none of [null, new Date(NOW.getTime() - 60_000).toISOString()]) {
        again();
        const gone = await start(renderer, { ...speaks(locale), ...away(none) });
        expect(gone.body.textContent, `${renderer} ${locale} ${none}`).not.toMatch(back);
        expect(gone.body.textContent).toContain(plain);
      }
    }
  });

  it('with the offline message alone, default says the workspace is away and no time', async () => {
    const h = await line(away('2026-12-28T05:30:00Z', { offline_mode: 'show_offline_message', offline_message: 'فردا هستیم' }));
    expect(h.q('.wy-head-home .wy-head-sub')!.textContent).not.toMatch(/پاسخ می‌دهیم/);
  });

  it('t2: the help page\'s button promises nothing of an online team while it is away', async () => {
    const cta = async (config: Record<string, unknown>) => {
      again();
      const h = await start('t2', { ...speaks('en'), replyEstimate: { minutes: 5 }, features: { knowledgeBase: true }, ...config }, { kb: { article: { id: 'a', slug: 'a', title: 'A', content: '<p>x</p>' } } });
      h.runtime.setTab('help', 'a');
      await flush(20);
      return h.q('.cta small')!.textContent;
    };
    expect(await cta({})).toBe('Chat with the team; Usually replies in about 5 minutes');
    const said = await cta(away(null));
    expect(said).not.toContain('5 minutes');
    expect(said).toBe("Chat with the team; We'll reply here as soon as we're back");
  });
});

describe('nothing known about the team', () => {
  const unknown = (more = {}) => ({ availability: { ...ONLINE.availability, unknown: true, ...more } });

  it.each(RENDERERS)('%s: neutral words, no "online" and no green dot; the chat stays open', async (renderer) => {
    for (const [locale, words, online] of [['fa', 'پیام خود را بفرستید', /آنلاین هستیم|آنلاین$/], ['en', 'Send us a message', /\bonline\b/i], ['tr', 'Bize mesaj yazın', /çevrimiçi/i]] as Array<[string, string, RegExp]>) {
      again();
      const h = await start(renderer, { ...speaks(locale), ...unknown({ labels: { online: "We're online" } }) });
      expect(h.panel.getAttribute('data-avail')).toBe('unknown');
      const { home } = await said(h);
      expect(home).toContain(words);
      // Said once in a line, not as the state and again as its pace.
      expect(home).not.toContain(`${words} · ${words}`);
      const header = h.q('[data-chat-header]')!.textContent!;
      expect(header, locale).toContain(words);
      expect(header, locale).not.toMatch(online);
      if (renderer === 'default') expect(h.q('[data-presence-label]')!.textContent).toBe(words);
      expect(h.q<HTMLTextAreaElement>('[data-msg-input]')!.disabled).toBe(false);
    }
  });

  it('the owner\'s own label stays, with the neutral words beside it', async () => {
    const h = await start('t1', unknown({ labels: { online: 'در خدمتیم', own: { online: 'در خدمتیم' } } }));
    expect(h.body.textContent).toContain('در خدمتیم · پیام خود را بفرستید');
  });

  it.each([['the last known state is kept', { state: 'offline' }, 'offline'], ['the mark goes with the first good answer', { state: 'online', unknown: true }, 'known']] as const)('%s', async (_name, first, want) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    let answer: Record<string, unknown> = want === 'offline' ? { state: 'online', unknown: true } : { state: 'online' };
    const h = boot({
      renderer: 'default', open: false,
      config: { availability: { offline_mode: 'capture_message', live_chat_enabled: true, ...first } },
      api: (u) => (u.includes('/api/widget/availability') ? { body: { availability: { offline_mode: 'capture_message', live_chat_enabled: true, labels: {}, next_open_at: null, ...answer } } } : undefined),
    });
    await flush(20);
    const ask = async () => {
      h.runtime.close();
      vi.setSystemTime(new Date(Date.now() + 61_000));
      h.runtime.open();
      await flush(20);
    };
    await ask();
    expect(h.panel.hasAttribute('data-avail')).toBe(false);
    const line = () => h.q('.wy-head-home .wy-head-sub')!.textContent;
    expect(line()).toBe(want === 'offline' ? 'به‌محض بازگشت، همین‌جا در گفتگو پاسخ می‌دهیم' : 'ما آنلاین هستیم');
    // And back again once the server can tell.
    answer = { state: 'online' };
    await ask();
    expect(line()).toBe('ما آنلاین هستیم');
    expect(h.panel.hasAttribute('data-avail')).toBe(false);
  });

  it('an answer that never came leaves what the page was given', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const h = boot({ renderer: 'default', open: false, config: ONLINE, api: (u) => (u.includes('/api/widget/availability') ? { status: 503, body: {} } : undefined) });
    await flush(20);
    vi.setSystemTime(new Date(Date.now() + 61_000));
    h.runtime.open();
    await flush(20);
    expect(h.fetches.some((u) => u.includes('/api/widget/availability'))).toBe(true);
    expect(h.q('.wy-head-home .wy-head-sub')!.textContent).toBe('ما آنلاین هستیم');
    expect(h.panel.hasAttribute('data-avail')).toBe(false);
  });
});
