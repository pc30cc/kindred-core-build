/**
 * An operator's first message to a visitor who never wrote opens the panel
 * by itself. That open is the widget's own open(), quietly: a full-screen
 * dialog on a phone, the focus left where the visitor has it, nothing left
 * unread, and the loader told (shell.onOpenState), so its open state, the
 * public onOpen event and the phone's sheet follow.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { boot, flush, resetWindow } from './coreFeaturesHarness';

const win = window as unknown as Record<string, unknown>;
beforeEach(() => resetWindow());
afterEach(() => { vi.restoreAllMocks(); delete win.matchMedia; });

const agent = (id: string, text: string) => ({
  id, sender_type: 'agent', role: 'agent', body: text, text, time: new Date().toISOString(), conversation_id: 'c-out',
});
const phone = (on: boolean) => {
  win.matchMedia = (q: string) => ({ matches: on && /max-width:640px/.test(q), addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
};

async function outreach(renderer: 'default' | 't1' | 't2' = 'default') {
  const h = boot({ renderer, open: false, conversations: [], history: { 'c-out': [agent('o0', 'Hello')] } });
  await flush(30);
  await new Promise((r) => setTimeout(r, 220)); // the boot's own look at the focus (200 ms)
  h.emitPollConversation('c-out', 'open');
  await flush(10);
  const field = document.createElement('input');
  document.body.appendChild(field);
  field.focus();
  h.emitPoll([agent('o1', 'Can I help?')]);
  await flush(10);
  return { h, field };
}

for (const renderer of ['default', 't1', 't2'] as const) {
  it(`${renderer}: opens on the chat as a dialog on a phone, and tells the loader once`, async () => {
    phone(true);
    const { h } = await outreach(renderer);
    expect(h.runtime.isOpen()).toBe(true);
    expect(h.panel.getAttribute('aria-modal')).toBe('true');
    expect(h.panel.getAttribute('aria-hidden')).toBe('false');
    expect(h.panel.hasAttribute('inert')).toBe(false);
    expect(h.body.textContent).toContain('Can I help?');
    expect(h.openStates).toEqual([true]);
  });
}

describe('on a computer', () => {
  it('leaves the focus on the page and nothing unread; the next message opens nothing again', async () => {
    phone(false);
    const { h, field } = await outreach();
    await new Promise((r) => setTimeout(r, 350)); // open()'s own focus waits 300 ms
    expect(document.activeElement).toBe(field);
    expect(h.panel.getAttribute('aria-modal')).toBeNull();
    expect(h.unread[h.unread.length - 1] || 0).toBe(0);
    h.runtime.close();
    h.runtime.open();
    h.emitPoll([agent('o2', 'Still here')]);
    await flush(10);
    expect(h.openStates).toEqual([true]);
  });
});
