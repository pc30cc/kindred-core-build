/**
 * The estimated reply time as visitors read it (docs/visitor-widget/P1.md §5):
 * Core's words in the place of each template's "a few minutes", never in the
 * place of the owner's own text; the chosen department's pace where it has
 * its own. With the SHIPPED runtime.js and renderers (coreFeaturesHarness.ts).
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { boot, click, flush, resetWindow } from './coreFeaturesHarness';
import { replyEstimateFor } from '../../../shared/replyEstimate';

beforeEach(() => { vi.useRealTimers(); resetWindow(); });
afterEach(() => { vi.restoreAllMocks(); });

const ONLINE = { availability: { state: 'online', offline_mode: 'contact_fallback', live_chat_enabled: true } };
const line = async (config: Record<string, unknown>) => {
  const h = boot({ renderer: 'default', config: { ...ONLINE, ...config } });
  await flush(20);
  return h;
};

describe('every template says the same pace, on home and in the empty chat', () => {
  const FEW = /چند دقیقه|few minutes/;
  for (const renderer of ['default', 't1', 't2'] as const) {
    it(renderer, async () => {
      for (const [locale, words] of [['fa', 'معمولاً در حدود ۳۰ دقیقه پاسخ می‌دهیم'], ['en', 'Usually replies in about 30 minutes']]) {
        resetWindow();
        vi.restoreAllMocks();
        const h = boot({ renderer, config: { ...ONLINE, locale, widgetLanguage: locale, replyEstimate: { minutes: 30 } } });
        await flush(20);
        const home = h.body.textContent!;
        h.runtime.setTab('chat');
        await flush(20);
        const thread = h.panel.textContent!;
        // t2's home names no pace of its own; none may promise the old one.
        if (renderer !== 't2') expect(home).toContain(words);
        expect(thread).toContain(words);
        for (const said of [home, thread]) expect(said).not.toMatch(FEW);
      }
    });
    it(`${renderer}: the owner's own text wins, and without an estimate the usual words stay`, async () => {
      const h = boot({ renderer, config: { ...ONLINE, replyEstimate: { minutes: 30 }, replyTimeText: 'تا یک روز کاری' } });
      await flush(20);
      h.runtime.setTab('chat');
      await flush(20);
      expect(h.panel.textContent).toContain('تا یک روز کاری');
      expect(h.panel.textContent).not.toContain('۳۰');
      resetWindow();
      vi.restoreAllMocks();
      const none = boot({ renderer, config: ONLINE });
      await flush(20);
      none.runtime.setTab('chat');
      await flush(20);
      expect(none.panel.textContent).toMatch(FEW);
    });
  }

  it('default: only a measured line changes home\'s header', async () => {
    const head = (h: Awaited<ReturnType<typeof line>>) => h.q('.wy-head-home')!.className;
    expect(head(await line({}))).toBe('wy-head wy-head-home');
    resetWindow();
    vi.restoreAllMocks();
    expect(head(await line({ replyEstimate: { minutes: 30 } }))).toBe('wy-head wy-head-home has-pace');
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
    const h = await line({ locale, widgetLanguage: locale, replyEstimate: { minutes } });
    expect(h.body.textContent).toContain(words);
  });

  it('without an estimate: the line as it always was', async () => {
    const h = await line({});
    expect(h.body.textContent).toContain('معمولاً در چند دقیقه پاسخ می‌دهیم');
  });

  it('the owner\'s own text wins, an emptied one too', async () => {
    const own = await line({ replyEstimate: { minutes: 10 }, replyTimeText: 'تا یک روز کاری' });
    expect(own.body.textContent).toContain('تا یک روز کاری');
    expect(own.body.textContent).not.toContain('۱۰');
    resetWindow();
    vi.restoreAllMocks();
    const none = await line({ replyEstimate: { minutes: 10 }, replyTimeText: '' });
    expect(none.body.textContent).not.toMatch(/پاسخ می‌دهیم/);
  });

  it('the chosen department\'s own pace, by the rule of shared/replyEstimate.ts', async () => {
    const estimate = { minutes: 10, departments: { fast: 5, slow: 0 } };
    const caps = { chat: true, audio: true, video: true };
    const visible = ['fast', 'slow', 'other', 'constructor'].map((id) => ({ id, name: id, caps, online: true, offline_mode: 'allow' }));
    for (const id of visible.map((d) => d.id)) {
      resetWindow();
      vi.restoreAllMocks();
      const h = boot({
        renderer: 'default', config: { ...ONLINE, locale: 'en', widgetLanguage: 'en', replyEstimate: estimate },
        api: (u) => (u.includes('/api/widget/departments/visible') ? { body: { mode: 'multi', visible_departments: visible } } : undefined),
      });
      await flush(20);
      expect(h.body.textContent).toContain('Usually replies in about 10 minutes');
      h.runtime.setTab('chat');
      await flush(20);
      click(h.q(`[data-dept-id="${id}"]`));
      await flush(20);
      const n = replyEstimateFor(estimate, id);
      const said = (h.env().t as (k: string) => string)('homeReplyFast');
      expect(said, id).toBe(n ? `Usually replies in about ${n} minutes` : 'Typically replies in a few minutes');
      expect(h.body.textContent, id).toContain(said);
    }
    expect(replyEstimateFor(estimate, 'slow')).toBeNull();
  });
});
