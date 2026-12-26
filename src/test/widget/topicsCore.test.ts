/**
 * Topics in every template (docs/visitor-widget/P1.md §4), with the SHIPPED
 * runtime.js, runtime-ext.js, runtime-late.js and the real renderers and
 * extras (coreFeaturesHarness.ts): a topic is one message of the visitor's,
 * sent by a press and by nothing else; one with a page opens it in a new tab
 * and sends nothing; one without its page, or whose AI is off, is a plain
 * question to the team (the server hands it over so); away, it fills the
 * leave-a-message form; and what was being typed is kept. t1 shows them on
 * home only where the workspace asked for it (`homeTopics`, P2C.md §4.4).
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { boot, click, flush, resetWindow, typeInto, type BootOptions, type Harness } from './coreFeaturesHarness';
import { visitorTopics, type ChatTemplateTopic } from '../../../shared/chatTemplateCatalog';

beforeEach(() => { vi.useRealTimers(); resetWindow(); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const RENDERERS = ['default', 't1', 't2'] as const;
const STORED: ChatTemplateTopic[] = [
  { label: 'پیگیری سفارش', icon: 'truck' },
  { label: 'پرسش از هوش مصنوعی', icon: 'chat', kind: 'ai', fallback: 'پرسش از پشتیبانی' },
  { label: 'رزرو دمو', icon: 'clock', kind: 'link', url: 'https://example.com/demo', fallback: 'درخواست دمو' },
];
/** The topics as /config gives them (the server's own rule). */
const given = (stored = STORED, aiAnswers = false) => visitorTopics(stored, { aiAnswers, locale: 'fa' });

/** Where a template first shows its topics: t2's home has none while the team is away, as here. */
const first = async (h: Harness, renderer: string) => { if (renderer === 't2') { expect(chips(h)).toEqual([]); h.runtime.setTab('chat'); await flush(20); } };

/** Home once the late pack (t1's topics on home) is in. */
async function start(renderer: (typeof RENDERERS)[number], opts: BootOptions = {}, topics = given()): Promise<Harness> {
  const h = boot({ renderer, ...opts, config: { templateOptions: { topics, ...(renderer === 't1' ? { homeTopics: true } : {}) }, ...opts.config } });
  await flush(20);
  await new Promise((r) => setTimeout(r, 340));
  await flush(20);
  h.runtime.__test.setConnectionState('online');
  return h;
}
const chips = (h: Harness) => Array.from(h.body.querySelectorAll<HTMLElement>('[data-topic]'));
const labels = (h: Harness) => chips(h).map((c) => c.getAttribute('data-topic'));
const chip = (h: Harness, label: string) => chips(h).find((c) => c.getAttribute('data-topic') === label)!;
const sent = (h: Harness) => h.posts.filter((p) => p.url === 'chat:sendMessage').map((p) => p.body.text);
/** What went out, with its file. */
const all = (h: Harness) => h.posts.filter((p) => p.url === 'chat:sendMessage').map((p) => ({ text: p.body.text, attachmentId: p.body.attachmentId ?? null }));
/** A file picked in the chat and not sent; on its way up, or up. */
async function withFile(renderer: (typeof RENDERERS)[number], state: 'ready' | 'uploading') {
  const h = await start(renderer, {
    media: true,
    send: () => ({ conversationId: 'c1', messageId: 'm1' }),
    config: { attachments: { enabled: true, allowedMimes: ['application/pdf'], maxSizeMb: 1 } },
    api: (u) => (state === 'uploading' && u.includes('/attachments/init') ? new Promise(() => {}) : undefined),
  });
  h.runtime.setTab('chat');
  await flush(20);
  const input = h.q('[data-attach-input]')!;
  Object.defineProperty(input, 'files', { configurable: true, value: [new File(['x'], 'id.pdf', { type: 'application/pdf' })] });
  input.dispatchEvent(new Event('change'));
  await new Promise((r) => setTimeout(r, 60));
  await flush(20);
  expect(h.q('[data-attach-preview]')!.hidden).toBe(false);
  return h;
}
/** The first topic, pressed on home (t2 shows none there while the team is away: its ask field, which opens a conversation the same way). */
async function press(h: Harness, renderer: string) {
  h.runtime.setTab('home');
  await flush(20);
  if (renderer === 't2') {
    const ask = h.q<HTMLTextAreaElement>('[data-home-ask]')!;
    typeInto(ask, 'پیگیری سفارش');
    ask.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  } else click(chip(h, 'پیگیری سفارش'));
  await flush(20);
}
const AWAY = { availability: { state: 'offline', offline_mode: 'contact_fallback', live_chat_enabled: true } };

for (const renderer of RENDERERS) {
  describe(renderer, () => {
    it('home (not t2’s) and an empty thread show them; painting sends nothing; a press sends its words once', async () => {
      const h = await start(renderer);
      await first(h, renderer);
      expect(labels(h)).toEqual(['پیگیری سفارش', 'پرسش از پشتیبانی', 'رزرو دمو']);
      h.runtime.setTab('chat');
      await flush(20);
      expect(labels(h)).toEqual(['پیگیری سفارش', 'پرسش از پشتیبانی', 'رزرو دمو']);
      h.runtime.setTab('home');
      await flush(20);
      expect(sent(h)).toEqual([]);
      await first(h, renderer);
      click(chip(h, 'پیگیری سفارش'));
      await flush(20);
      expect(h.panel.getAttribute('data-view')).toBe('chat');
      expect(sent(h)).toEqual(['پیگیری سفارش']);
      expect(chips(h)).toEqual([]);
    });

    it('in the thread: sent as the visitor\'s message, with what they were typing left in the composer', async () => {
      const h = await start(renderer);
      h.runtime.setTab('chat');
      await flush(20);
      typeInto(h.q<HTMLTextAreaElement>('[data-msg-input]')!, 'نیمه‌کاره');
      click(chip(h, 'پیگیری سفارش'));
      await flush(20);
      expect(sent(h)).toEqual(['پیگیری سفارش']);
      expect(h.q<HTMLTextAreaElement>('[data-msg-input]')!.value).toBe('نیمه‌کاره');
    });

    if (renderer !== 't2') it('from home, a draft already in the composer is there after the topic went', async () => {
      const h = await start(renderer);
      h.runtime.setTab('chat');
      await flush(20);
      typeInto(h.q<HTMLTextAreaElement>('[data-msg-input]')!, 'نیمه‌کاره');
      h.runtime.setTab('home');
      await flush(20);
      click(chip(h, 'پیگیری سفارش'));
      await flush(20);
      expect(sent(h)).toEqual(['پیگیری سفارش']);
      expect(h.q<HTMLTextAreaElement>('[data-msg-input]')!.value).toBe('نیمه‌کاره');
    });

    it('a file and a quote the visitor has not sent stay unsent: only the topic\'s words go', async () => {
      const h = await withFile(renderer, 'ready');
      await press(h, renderer);
      expect(all(h)).toEqual([{ text: 'پیگیری سفارش', attachmentId: null }]);
      expect(h.q('[data-attach-preview]')!.hidden).toBe(false);
      // Sent when the visitor sends it.
      click(h.q('[data-send-btn]'));
      await flush(20);
      expect(all(h)[1]).toEqual({ text: '', attachmentId: 'att-1' });
    });

    it('a file still on its way up holds nothing back, and what was being typed is not touched', async () => {
      const h = await withFile(renderer, 'uploading');
      typeInto(h.q<HTMLTextAreaElement>('[data-msg-input]')!, 'نیمه‌کاره');
      await press(h, renderer);
      expect(all(h)).toEqual([{ text: 'پیگیری سفارش', attachmentId: null }]);
      expect(h.q<HTMLTextAreaElement>('[data-msg-input]')!.value).toBe('نیمه‌کاره');
      expect(h.q('[data-attach-preview]')!.hidden).toBe(false);
    });

    if (renderer !== 't2') it('a pre-chat form in the way: the last words pressed wait, above what was being typed, which is not lost', async () => {
      const h = await start(renderer, { identity: { identity_state: 'anonymous', contact: null, prechat: { ask_name: true, require_name: true, timing: 'always' } } });
      const drafts = () => h.runtime.__test.chatState().drafts;
      const topic = async (label: string) => {
        h.runtime.setTab('home');
        await flush(20);
        click(chip(h, label));
        await flush(20);
      };
      await topic('پیگیری سفارش');
      expect(Object.values(drafts())).toEqual(['پیگیری سفارش']);
      await topic('پرسش از پشتیبانی');
      expect(Object.values(drafts())).toEqual(['پرسش از پشتیبانی']);
      const key = Object.keys(drafts())[0];
      drafts()[key] = 'نیمه‌کاره';
      await topic('پیگیری سفارش');
      await topic('پیگیری سفارش');
      expect(drafts()[key]).toBe('پیگیری سفارش\nنیمه‌کاره');
      expect(sent(h)).toEqual([]);
    });

    it('one with a page says so to a screen reader and to the eye, on home and in the thread; the others do not', async () => {
      const h = await start(renderer, { config: { availability: { state: 'online', offline_mode: 'contact_fallback', live_chat_enabled: true } } });
      const check = () => {
        const page = chip(h, 'رزرو دمو');
        expect(page.textContent!.replace(/\s+/g, ' ').trim()).toMatch(/^رزرو دمو ?در زبانه‌ی تازه باز می‌شود$/);
        expect(page.querySelectorAll('.sr-only')).toHaveLength(1);
        expect(page.querySelector('svg[aria-hidden="true"] path[d^="M8 16"]')).not.toBeNull();
        expect(chip(h, 'پیگیری سفارش').textContent!.trim()).toBe('پیگیری سفارش');
      };
      check();
      h.runtime.setTab('chat');
      await flush(20);
      check();
      h.runtime.refreshIdentity();
      await flush(20);
      check();
    });

    it('one with a page opens it in a new tab and sends nothing, on home and in the thread', async () => {
      const open = vi.spyOn(window, 'open').mockImplementation(() => null);
      const h = await start(renderer);
      await first(h, renderer);
      click(chip(h, 'رزرو دمو'));
      h.runtime.setTab('chat');
      await flush(20);
      click(chip(h, 'رزرو دمو'));
      await flush(20);
      expect(open.mock.calls).toEqual(Array(2).fill(['https://example.com/demo', '_blank', 'noopener,noreferrer']));
      expect(sent(h)).toEqual([]);
    });

    it('no page set yet, and no AI: contact chips that say so and reach the team', async () => {
      const open = vi.spyOn(window, 'open').mockImplementation(() => null);
      const h = await start(renderer, {}, given(STORED.map(({ url: _url, ...t }) => t)));
      await first(h, renderer);
      expect(labels(h)).toEqual(['پیگیری سفارش', 'پرسش از پشتیبانی', 'درخواست دمو']);
      click(chip(h, 'درخواست دمو'));
      await flush(20);
      expect(open).not.toHaveBeenCalled();
      expect(sent(h)).toEqual(['درخواست دمو']);
    });

    it('the team away: written into the leave-a-message form (default), or kept as a message in the thread (t1, t2), once', async () => {
      const h = await start(renderer, { config: AWAY });
      await first(h, renderer);
      click(chip(h, 'پیگیری سفارش'));
      await flush(20);
      if (renderer === 'default') {
        expect(h.q<HTMLTextAreaElement>('[data-fb="message"]')!.value).toBe('پیگیری سفارش');
        expect(sent(h)).toEqual([]);
      } else {
        expect(h.q('[data-fb]')).toBeNull();
        expect(sent(h)).toEqual([]);
        const kept = h.posts.filter((p) => p.url.includes('/api/widget/offline-messages'));
        expect(kept.map((p) => p.body.message)).toEqual(['پیگیری سفارش']);
      }
    });

    it('away with the offline message alone: no topic to press, on home or in the thread', async () => {
      const h = await start(renderer, { config: { availability: { ...AWAY.availability, offline_mode: 'show_offline_message', offline_message: 'فردا هستیم' } } });
      expect(chips(h)).toEqual([]);
      h.runtime.setTab('chat');
      await flush(20);
      expect(chips(h)).toEqual([]);
      expect(h.body.textContent).toContain('فردا هستیم');
    });

    it('none set: no chip anywhere', async () => {
      const h = await start(renderer, {}, []);
      expect(chips(h)).toEqual([]);
      h.runtime.setTab('chat');
      await flush(20);
      expect(chips(h)).toEqual([]);
    });
  });
}

describe('t1 without `homeTopics`: a widget with saved topics keeps the home it always had', () => {
  /** Home's markup, and the names of the topics in an empty thread. */
  const look = async (templateOptions: Record<string, unknown>) => {
    resetWindow();
    vi.restoreAllMocks();
    const h = await start('t1', { config: { templateOptions } });
    const home = h.body.innerHTML;
    h.runtime.setTab('chat');
    await flush(20);
    const thread = labels(h);
    h.runtime.setTab('home');
    await flush(20);
    expect(h.body.innerHTML).toBe(home);
    return { home, thread, onHome: labels(h) };
  };
  it('the option absent or off: the home of a workspace without topics, and the thread\'s chips as before', async () => {
    const none = await look({});
    for (const options of [{ topics: given() }, { topics: given(), homeTopics: false }]) {
      const got = await look(options);
      expect(got.home).toBe(none.home);
      expect(got.thread).toEqual(['پیگیری سفارش', 'پرسش از پشتیبانی', 'رزرو دمو']);
    }
    const on = await look({ topics: given(), homeTopics: true });
    expect(on.home).not.toBe(none.home);
    expect(on.onHome).toEqual(on.thread);
  });
});

it('t2: the order row still starts one conversation with its own words', async () => {
  const h = await start('t2', { config: { commerce: { trackOrder: true }, templateOptions: { topics: [] } } }, []);
  const row = h.q('[data-home-action="track-order"]');
  expect(row).not.toBeNull();
  const words = row!.getAttribute('data-topic')!;
  click(row);
  await flush(20);
  expect(sent(h)).toEqual([words]);
});
