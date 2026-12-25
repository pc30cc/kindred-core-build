/**
 * The picture viewer shows the picture the visitor opened last, however long
 * an earlier one takes to arrive.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { boot, click, flush, resetWindow, type ApiAnswer } from './coreFeaturesHarness';

beforeEach(() => resetWindow());
afterEach(() => vi.restoreAllMocks());

const picture = (id: string, attachmentId: string) => ({
  id, sender_type: 'agent', role: 'agent', text: 'photo', time: new Date().toISOString(), conversation_id: 'c1',
  attachment: { id: attachmentId, file_name: attachmentId + '.png', mime_type: 'image/png', size_bytes: 5, kind: 'image' },
});

async function openThread() {
  const arrive: Record<string, () => void> = {};
  const url = URL as unknown as { createObjectURL: (b: unknown) => string };
  url.createObjectURL = (b) => 'blob:' + (b as { tag: string }).tag;
  const h = boot({
    conversations: [{ id: 'c1' }],
    history: { c1: [picture('m1', 'aaa'), picture('m2', 'bbb')] },
    config: { attachments: { enabled: true, allowedMimes: ['image/png'] } },
    api: (u) => {
      const id = (/attachments\/(aaa|bbb)/.exec(u) || [])[1];
      if (!id) return undefined;
      return new Promise<ApiAnswer>((res) => {
        arrive[id] = () => res({ raw: { ok: true, status: 200, headers: { get: () => null }, blob: () => Promise.resolve({ tag: id }) } });
      });
    },
  });
  await flush(20);
  h.runtime.__test.openConversation('c1');
  await flush(20);
  return {
    h,
    arrive: async (id: string) => { arrive[id](); await flush(); },
    open: async (id: string) => { click(h.q(`[data-att-preview="${id}"]`)); await flush(); },
    close: () => click(h.q('[data-att-lightbox-close]')),
    shown: () => h.q('[data-att-lightbox-img]')!.getAttribute('src'),
  };
}

it('a picture closed before it arrived does not take the next one\'s place', async () => {
  const v = await openThread();
  await v.open('aaa');
  v.close();
  await v.open('bbb');
  await v.arrive('bbb');
  expect(v.shown()).toBe('blob:bbb');
  await v.arrive('aaa');
  expect(v.shown()).toBe('blob:bbb');
  // Opened again, it is there.
  v.close();
  await v.open('aaa');
  expect(v.shown()).toBe('blob:aaa');
}, 20_000);

it('one that arrives after the viewer closed leaves it empty', async () => {
  const v = await openThread();
  await v.open('aaa');
  v.close();
  await v.arrive('aaa');
  expect(v.shown()).toBeNull();
}, 20_000);
