/**
 * The focus the panel gives itself comes late: the composer takes it 200 ms
 * after the visitor's identity is known and 300 ms after the panel opened
 * (else the panel's first control). In every template (the SHIPPED runtime.js
 * and renderers, the real clock), what the visitor went to meanwhile keeps it:
 * a field being typed in, a button. On a phone the composer they tapped too.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { boot, flush, resetWindow, typeInto, type BootOptions, type Harness } from './coreFeaturesHarness';

beforeEach(() => { vi.useRealTimers(); resetWindow(); localStorage.clear(); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const at = new Date().toISOString();
const THREAD: BootOptions = {
  conversations: [{ id: 'c1', operatorName: 'سارا', operatorOnline: true }],
  history: { c1: [{ id: 'a1', role: 'agent', sender_type: 'agent', sender_name: 'سارا', text: 'سلام', time: at }] },
};
const PRECHAT = { identity_state: 'anonymous', contact: null, prechat: { ask_name: true, require_name: true, ask_email: true, require_email: true, ask_phone: false, require_phone: false, timing: 'always' } };
const composer = (h: Harness) => h.q<HTMLTextAreaElement>('[data-msg-input]')!;
const later = () => new Promise((r) => setTimeout(r, 360));

describe.each(['default', 't1', 't2'] as const)('%s', (renderer) => {
  /** The closed panel, its thread or its form drawn and the line up, opened now: both timers are still to come. */
  async function opened(opts: BootOptions): Promise<Harness> {
    const h = boot({ renderer, open: false, ...(opts.conversations ? { hint: { tab: 'chat', conversationId: 'c1' } } : {}), ...opts });
    await flush(4);
    if (!opts.conversations) h.runtime.setTab('chat');
    h.runtime.open();
    await flush(4);
    h.runtime.__test.setConnectionState('online');
    return h;
  }

  it('a button the visitor went to within the opening keeps the focus; with none, the composer has it', async () => {
    let h = await opened(THREAD);
    const back = h.q<HTMLButtonElement>('[data-chat-header] [data-view-back]')!;
    back.focus();
    await later();
    expect(h.shadow.activeElement).toBe(back);
    resetWindow();
    h = await opened(THREAD);
    await later();
    expect(h.shadow.activeElement).toBe(composer(h));
  });

  it('a pre-chat field being typed in keeps it', async () => {
    const h = await opened({ identity: PRECHAT });
    const email = h.q<HTMLInputElement>('[data-prechat="email"]')!;
    email.focus();
    typeInto(email, 'a@');
    await later();
    expect(h.shadow.activeElement).toBe(h.q('[data-prechat="email"]'));
    expect(h.q<HTMLInputElement>('[data-prechat="email"]')!.value).toBe('a@');
  });

  it('on a phone the composer the visitor tapped keeps it (its keyboard stays)', async () => {
    // As in a browser: every element has a box, so the panel has a first control to go to.
    vi.spyOn(HTMLElement.prototype, 'getClientRects').mockImplementation(() => [{}] as unknown as DOMRectList);
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: /coarse/.test(q), media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
    let h = await opened(THREAD);
    composer(h).focus();
    await later();
    expect(h.shadow.activeElement).toBe(composer(h));
    resetWindow();
    h = await opened(THREAD);
    await later();
    expect(h.panel.contains(h.shadow.activeElement)).toBe(true);
  });

  it('an open nobody asked for leaves the page\'s own field the focus, however late the identity comes', async () => {
    const field = document.body.appendChild(document.createElement('input'));
    const h = boot({ renderer, open: false, hint: { tab: 'chat', conversationId: 'c1' }, ...THREAD });
    field.focus();
    h.runtime.open(true);
    await flush(4);
    h.runtime.__test.setConnectionState('online');
    await later();
    expect(h.runtime.isOpen()).toBe(true);
    expect(document.activeElement).toBe(field);
    // Closed and opened by the visitor, it has the focus as ever.
    h.runtime.close();
    h.runtime.open();
    await later();
    expect(h.shadow.activeElement).toBe(composer(h));
  });
});
