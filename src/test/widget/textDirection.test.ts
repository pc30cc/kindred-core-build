/**
 * Which way a line reads in the widget (the SHIPPED runtime.js and every
 * template):
 *
 *   - what someone wrote (a message, a name, an article's title) reads by its
 *     own first letter, so a line cut to one row loses its end, never its
 *     beginning, and a closing question mark stays at its end;
 *   - the widget's own sentences read as the widget, whatever letter a name
 *     in them begins with.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { boot, flush, resetWindow, type Dict } from './coreFeaturesHarness';

const RENDERERS = ['default', 't1', 't2'] as const;
const at = () => new Date().toISOString();
const INVITE = (id: string): Dict => ({
  id, conversation_id: 'c1', role: 'system', sender_type: 'system', text: 'invited', time: at(),
  metadata: { kind: 'call_invitation', invitation_id: 'inv-1', channel: 'audio', status: 'pending', operator_name: 'Emma Wilson', expires_at: new Date(Date.now() + 300_000).toISOString() },
});

beforeEach(resetWindow);
afterEach(() => { vi.restoreAllMocks(); });

describe('the preview beside the closed launcher', () => {
  async function closed() {
    const h = boot({
      realtime: true, open: false, hint: { tab: 'chat', conversationId: 'c1' }, conversations: [{ id: 'c1', status: 'open' }],
      history: { c1: [{ id: 'v-1', role: 'visitor', sender_type: 'visitor', text: 'سلام', time: at() }] },
    });
    await flush(40);
    h.runtime.__test.setConnectionState('online');
    await flush(5);
    return h;
  }

  it('a call invitation reads as the widget, a Latin name at its front or not', async () => {
    const h = await closed();
    h.emitMessages([INVITE('i-1')]);
    const toast = h.q<HTMLElement>('.gs-toast')!;
    expect(toast.dir).toBe('rtl');
    expect(toast.querySelector('.gs-toast-body')!.textContent).toBe('Emma Wilson شما را به تماس صوتی دعوت کرد');
    expect(toast.querySelector('.gs-toast-body')!.hasAttribute('dir')).toBe(false);
  });

  it('a person\'s own words, and the name above them, read by their first letter', async () => {
    const h = await closed();
    h.emitMessages([{ id: 'o-1', conversation_id: 'c1', role: 'agent', sender_type: 'agent', sender_name: 'Emma Wilson', text: 'Is it ready?', time: at() }]);
    const toast = h.q<HTMLElement>('.gs-toast')!;
    expect(toast.querySelector('.gs-toast-title')!.getAttribute('dir')).toBe('auto');
    expect(toast.querySelector('.gs-toast-body')!.getAttribute('dir')).toBe('auto');
  });
});

describe.each(RENDERERS)('%s: lines cut to one row', (renderer) => {
  it('a conversation\'s last line: by its writer\'s first letter, or as the widget when the sentence is the widget\'s', async () => {
    const row = (id: string, over: Dict) => ({ id, status: 'closed', preview: 'Is it ready?', updatedAt: at(), lastMessageAt: at(), operatorName: 'Emma Wilson', hasVisitorMessage: true, ...over });
    const h = boot({
      renderer,
      api: (url) => (/\/api\/widget\/conversations(\?|$)/.test(url) ? {
        body: { conversations: [row('c1', {}), row('c2', { systemKind: 'routing_agent_joined', systemMeta: { agent_name: 'Emma Wilson' } })] },
      } : undefined),
    });
    await flush(40);
    h.q<HTMLElement>('[data-view="list"]')?.click();
    await flush(20);
    const line = (id: string) => h.q(`[data-conversation-open="${id}"]`)!.querySelector('.conv-preview, .l2 em')!;
    expect(line('c1').getAttribute('dir')).toBe('auto');
    expect(line('c2').textContent).toContain('Emma Wilson');
    expect(line('c2').getAttribute('dir')).toBe('rtl');
  });

  it('an article\'s title in the help list and at the top of the article', async () => {
    const title = 'How do I change my delivery address?';
    const h = boot({ renderer, kb: { articles: [{ id: 'a1', slug: 'a1', title }], article: { id: 'a1', slug: 'a1', title, content: 'x' } } });
    await flush(40);
    h.runtime.open();
    const titled = () => Array.from(h.panel.querySelectorAll('*')).filter((e) => !e.children.length && e.textContent === title);
    for (const e of titled()) expect(e.getAttribute('dir'), e.outerHTML).toBe('auto');
    h.q<HTMLElement>('[data-view="help"]')?.click();
    await flush(20);
    expect(h.q('[data-kb-slug="a1"]')).toBeTruthy();
    for (const e of titled()) expect(e.getAttribute('dir'), e.outerHTML).toBe('auto');
    h.q<HTMLElement>('[data-kb-slug="a1"]')!.click();
    await flush(20);
    expect(titled().length).toBeGreaterThan(0);
    for (const e of titled()) expect(e.getAttribute('dir'), e.outerHTML).toBe('auto');
  });
});

it('such a line stays on its row\'s side', () => {
  const css = readFileSync('public/widget/runtime.css', 'utf8');
  expect(css).toMatch(/\[dir='auto'\] \{ text-align: -webkit-match-parent; text-align: match-parent; \}/);
});
