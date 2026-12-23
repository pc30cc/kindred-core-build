/**
 * The leave-a-message form keeps what the visitor typed until it is sent:
 * coming back to the tab (the thread list is read again), another view, a
 * reopened panel or a repaint never empties it, nor moves the focus.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { boot, click, flush, resetWindow, typeInto, type BootOptions, type Harness } from './coreFeaturesHarness';

beforeEach(() => resetWindow());
afterEach(() => vi.restoreAllMocks());

const AWAY = { state: 'offline', offline_mode: 'capture_message', next_open_at: null };
const CASES = [
  ['default', 'the team is away', AWAY],
  ['t1', 'the monthly quota is full', { ...AWAY, quota_full: true }],
  ['t2', 'the monthly quota is full', { ...AWAY, quota_full: true }],
] as const;
const TEXT = 'My order 1234 never came';

async function form(opts: BootOptions) {
  const h = boot(opts);
  await flush(20);
  h.runtime.setTab('chat');
  await flush(20);
  await new Promise((r) => setTimeout(r, 320)); // the open's own look at the focus (300 ms)
  return h;
}
const field = (h: Harness, k: string) => h.q<HTMLInputElement>(`[data-fb="${k}"]`)!;
const fill = (h: Harness) => { typeInto(field(h, 'name'), 'Ali'); typeInto(field(h, 'email'), 'ali@example.com'); typeInto(field(h, 'message'), TEXT); };
const values = (h: Harness) => ['name', 'email', 'message'].map((k) => field(h, k)?.value);
const FILLED = ['Ali', 'ali@example.com', TEXT];
const focused = (h: Harness) => (h.panel.getRootNode() as ShadowRoot).activeElement;

/** The visitor comes back to the page after 40 s: the thread list is read again. */
async function comeBack(h: Harness) {
  const real = Date.now;
  vi.spyOn(Date, 'now').mockImplementation(() => real.call(Date) + 40_000);
  const lists = () => h.fetches.filter((u) => /\/conversations\?/.test(u)).length;
  const before = lists();
  document.dispatchEvent(new Event('visibilitychange'));
  await flush(30);
  expect(lists()).toBeGreaterThan(before);
}

for (const [renderer, why, availability] of CASES) {
  describe(`${renderer}, ${why}`, () => {
    it('coming back to the tab keeps the values, the field in focus and its caret', async () => {
      const h = await form({ renderer, config: { availability } });
      fill(h);
      const message = field(h, 'message') as unknown as HTMLTextAreaElement;
      message.focus();
      message.setSelectionRange(3, 3);
      await comeBack(h);
      expect(values(h)).toEqual(FILLED);
      expect(focused(h)).toBe(field(h, 'message'));
      expect(field(h, 'message').selectionStart).toBe(3);
    });

    it('another view and a reopened panel keep the values', async () => {
      const h = await form({ renderer, config: { availability } });
      fill(h);
      h.runtime.setTab('home');
      await flush(10);
      h.runtime.setTab('chat');
      await flush(10);
      expect(values(h)).toEqual(FILLED);
      h.runtime.close();
      await flush(10);
      h.runtime.open();
      await flush(10);
      expect(values(h)).toEqual(FILLED);
    });
  });
}

describe('the form redrawn in other words', () => {
  it('keeps the values, the focus and the caret', async () => {
    const availability: Record<string, unknown> = { ...AWAY };
    const h = await form({ config: { availability } });
    fill(h);
    const was = field(h, 'message');
    was.focus();
    was.setSelectionRange(3, 5);
    // The quota ran out meanwhile: the form's intro says that now.
    availability.quota_full = true;
    h.runtime.__test.callSurface({ minimized: true });
    await flush(10);
    expect(field(h, 'message')).not.toBe(was);
    expect(values(h)).toEqual(FILLED);
    expect(focused(h)).toBe(field(h, 'message'));
    expect([field(h, 'message').selectionStart, field(h, 'message').selectionEnd]).toEqual([3, 5]);
  });
});

describe('a privacy line the workspace adds while the form is open', () => {
  it('comes into the form, which keeps the values', async () => {
    const prechat: Record<string, unknown> = { ask_name: true, ask_email: true, timing: 'never' };
    const h = await form({ config: { availability: AWAY }, identity: { identity_state: 'anonymous', contact: null, prechat } });
    fill(h);
    expect(h.q('[data-prechat-privacy]')).toBeNull();
    prechat.privacy = { text: null, url: 'https://shop.test/privacy', consent: true };
    (h.runtime as unknown as { refreshIdentity: () => void }).refreshIdentity();
    await flush(20);
    expect(h.q('[data-prechat-privacy] [data-prechat-consent]')).not.toBeNull();
    expect(values(h)).toEqual(FILLED);
  });
});

describe('sent', () => {
  it('the form starts empty the next time, with the details given', async () => {
    const h = await form({ config: { availability: AWAY } });
    fill(h);
    click(h.q('[data-fb-submit]'));
    await flush(30);
    expect(h.posts.filter((p) => p.url.endsWith('/offline-messages'))).toHaveLength(1);
    h.runtime.setTab('home');
    await flush(10);
    h.runtime.__test.startNew();
    await flush(20);
    expect(values(h)).toEqual(['Ali', 'ali@example.com', '']);
    expect(h.q<HTMLButtonElement>('[data-fb-submit]')!.disabled).toBe(false);
  });

  it('a repaint while it is being sent leaves it one send', async () => {
    let answer: () => void = () => {};
    const h = await form({
      config: { availability: AWAY },
      api: (url) => (url.endsWith('/offline-messages')
        ? new Promise((r) => { answer = () => r({ body: { captured: true, conversation_id: 'c-off' } }); }) : undefined),
    });
    fill(h);
    click(h.q('[data-fb-submit]'));
    await flush(5);
    h.runtime.__test.callSurface({ minimized: true });
    await flush(5);
    h.q<HTMLButtonElement>('[data-fb-submit]')!.click(); // a disabled button takes none
    await flush(5);
    expect(h.posts.filter((p) => p.url.endsWith('/offline-messages'))).toHaveLength(1);
    answer();
    await flush(20);
  });

  it('nor does a form drawn afresh meanwhile send it twice; one that failed can be sent from there', async () => {
    const answers: Array<(status: number) => void> = [];
    const h = await form({
      config: { availability: AWAY },
      api: (url) => (url.endsWith('/offline-messages')
        ? new Promise((r) => { answers.push((status) => r({ status, body: status === 200 ? { captured: true, conversation_id: 'c-off' } : {} })); }) : undefined),
    });
    const posts = () => h.posts.filter((p) => p.url.endsWith('/offline-messages')).length;
    const submit = () => h.q<HTMLButtonElement>('[data-fb-submit]')!;
    fill(h);
    click(submit());
    await flush(5);
    h.runtime.setTab('home');
    await flush(10);
    h.runtime.setTab('chat');
    await flush(10);
    expect(values(h)).toEqual(FILLED);
    submit().click(); // a disabled button takes none
    await flush(5);
    expect(posts()).toBe(1);

    answers[0](500);
    await flush(20);
    expect(submit().disabled).toBe(false);
    expect(h.q('[data-fb-status]')!.className).toContain('error');
    expect(values(h)).toEqual(FILLED);
    submit().click();
    await flush(5);
    expect(posts()).toBe(2);
    answers[1](200);
    await flush(20);
    expect(h.body.textContent).toContain(TEXT);
    expect(h.q('[data-fb-submit]')).toBeNull();
  });
});
