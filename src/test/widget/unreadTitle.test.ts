/**
 * "(n) " in front of the page's title while the chat has unread replies: the
 * SHIPPED runtime.js in jsdom. The title belongs to the page, so whatever the
 * page itself wrote last is what stays under the count and after it (a
 * single-page site changes its title without a reload).
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { boot, flush, resetWindow } from './coreFeaturesHarness';

beforeEach(() => { resetWindow(); });
afterEach(() => { vi.restoreAllMocks(); });

/** A visitor on thread c1 with the panel closed: every reply is unread until it opens. */
async function closedPanel(title: string) {
  document.title = title;
  const h = boot({ realtime: true, hint: { tab: 'chat', conversationId: 'c1' }, conversations: [{ id: 'c1' }], history: { c1: [
    { id: 'v0', role: 'visitor', sender_type: 'contact', text: 'hi', time: '2026-01-01T00:00:00Z' },
  ] } });
  await flush(40);
  h.runtime.__test.setConnectionState('online');
  h.runtime.setTab('chat');
  await flush(5);
  h.runtime.close();
  await flush(5);
  let n = 0;
  return {
    reply: async () => {
      n += 1;
      h.emitMessages([{ id: `op-${n}`, conversation_id: 'c1', role: 'agent', sender_type: 'agent', text: `reply ${n}`, time: new Date().toISOString() }]);
      await flush(5);
    },
    read: async () => { h.runtime.open(); await flush(10); },
  };
}

describe('the unread count in the page\'s title', () => {
  it('is put in front of it, updated, and gone once read', async () => {
    const c = await closedPanel('Page A');
    await c.reply();
    expect(document.title).toBe('(1) Page A');
    await c.reply();
    expect(document.title).toBe('(2) Page A');
    await c.read();
    expect(document.title).toBe('Page A');
  });

  it('the page moved on meanwhile: reading leaves its own new title', async () => {
    const c = await closedPanel('Page A');
    await c.reply();
    document.title = 'Page B';
    await c.read();
    expect(document.title).toBe('Page B');
  });

  it('the page moved on meanwhile: the next reply counts in front of the new title', async () => {
    const c = await closedPanel('Page A');
    await c.reply();
    document.title = 'Page B';
    await c.reply();
    expect(document.title).toBe('(2) Page B');
    await c.read();
    expect(document.title).toBe('Page B');
  });

  it('a page without a title of its own: the counts never stack', async () => {
    const c = await closedPanel('');
    await c.reply();
    await c.reply();
    expect(document.title).toBe('(2)');
    await c.read();
    expect(document.title).toBe('');
  });
});
