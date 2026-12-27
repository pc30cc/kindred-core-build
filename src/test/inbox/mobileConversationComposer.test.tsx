/**
 * The mobile shell's conversation screen (src/mobile/MobileConversationPage.tsx)
 * reads its conversation by id, whichever list it was opened from: the
 * visitor is named, and files, voice notes and emoji are offered only once it
 * is known that the operator answers there, not the AI. A reply that is not
 * sent is back in its own conversation with its file, and says so. A
 * conversation deleted meanwhile is left for the list. A reply the channel did
 * not take, and a customer's file that did not come, say so in the thread.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

type Send = { conversation_id: string; body: string; attachment_id: string | null; client_message_id: string };
const net = vi.hoisted(() => ({
  conversation: null as Record<string, unknown> | null,
  deleted: false,
  messages: [] as Array<Record<string, unknown>>,
  sends: [] as Array<{ args: unknown; ok: () => void; fail: (code: string) => void }>,
}));
const toastSpy = vi.hoisted(() => vi.fn());

vi.mock('@/lib/conversations-api', async (orig) => {
  const actual = await orig<typeof import('@/lib/conversations-api')>();
  return {
    ...actual,
    conversationsApi: {
      ...actual.conversationsApi,
      // The Main list never holds an AI-managed conversation.
      list: async () => ({
        conversations: net.conversation && net.conversation.ai_state !== 'ai_managed' ? [net.conversation] : [],
      }),
      getConversation: async () => {
        if (net.deleted) throw new Error('conversation_not_found');
        if (!net.conversation) throw new Error('bad gateway');
        return { conversation: net.conversation };
      },
      initAttachment: async () => ({ attachment_id: 'att-1' }),
      uploadAttachment: async () => ({ ok: true }),
      deleteAttachment: async () => undefined,
      sendMessage: (args: unknown) => new Promise((resolve, reject) => {
        net.sends.push({
          args,
          ok: () => resolve({ ok: true }),
          fail: (code) => reject(Object.assign(new Error(code), { code })),
        });
      }),
    },
  };
});
vi.mock('@/i18n', () => ({ useTranslation: () => ({ t: (k: string) => k, dir: 'rtl', locale: 'fa' }) }));
vi.mock('@/features/auth/AuthContext', () => ({ useAuth: () => ({ user: { id: 'me' } }) }));
vi.mock('@/hooks/useWorkspace', () => ({ useCurrentWorkspace: () => ({ id: 'ws-1', slug: 'shop', name: 'Shop' }) }));
vi.mock('@/hooks/useInboxRealtime', () => ({ useInboxRealtime: () => undefined }));
// The workspace's inbox channel, as the list hook hears it.
const push = vi.hoisted(() => ({ event: null as null | ((payload: Record<string, unknown>) => void) }));
vi.mock('@/realtime/keepSubscribed', () => ({
  keepSubscribed: (_ws: string, channel: string, handlers: { onEvent?: (p: Record<string, unknown>) => void }) => {
    if (channel === 'ws:ws-1:inbox') push.event = handlers.onEvent ?? null;
    return () => { push.event = null; };
  },
}));
vi.mock('@/hooks/use-toast', () => ({ toast: toastSpy, useToast: () => ({ toast: toastSpy, toasts: [] }) }));
vi.mock('@/lib/toast', () => ({ toast: { success: () => undefined, error: (title: string, more: object) => toastSpy({ title, ...more, variant: 'destructive' }) } }));
vi.mock('@/hooks/useVisitorNetwork', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  addVisitorNetwork: async () => undefined,
}));
vi.mock('@/hooks/useConversations', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  useConversationMessages: () => ({ data: net.messages, isLoading: false }),
  useMarkConversationSeen: () => ({ mutate: () => undefined }),
}));

const { default: MobileConversationPage } = await import('@/mobile/MobileConversationPage');
const { clearComposerDrafts } = await import('@/lib/composerDrafts');

function open() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/shop/inbox/c-1']}>
        <Routes>
          <Route path="/:slug/inbox" element={<p>the list</p>} />
          <Route path="/:slug/inbox/:conversationId" element={<MobileConversationPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
const conversation = (ai_state: string | null) => ({
  id: 'c-1', status: 'open', ai_state, metadata: {}, contacts: { id: 'p-1', name: 'Mina', email: null },
});
const box = () => document.querySelector('textarea') as HTMLTextAreaElement;
const type = (text: string) => fireEvent.change(box(), { target: { value: text } });
const send = async () => {
  await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'inbox.send' }).at(-1)!); });
};
const sent = (n: number) => net.sends[n].args as Send;

beforeEach(() => {
  net.conversation = conversation(null);
  net.deleted = false;
  net.messages = [];
  net.sends.length = 0;
  toastSpy.mockReset();
  clearComposerDrafts();
  Element.prototype.scrollTo = (() => undefined) as never;
  URL.createObjectURL = () => 'blob:preview';
  URL.revokeObjectURL = () => undefined;
});
afterEach(cleanup);

describe('who answers', () => {
  it('names the visitor of a conversation the AI answers, and offers no file, voice note or emoji there', async () => {
    net.conversation = conversation('ai_managed');
    open();
    expect(await screen.findByText('Mina')).toBeTruthy();
    expect(screen.queryByLabelText('Attach file')).toBeNull();
    expect(screen.queryByLabelText('Record voice message')).toBeNull();
    expect(screen.getByLabelText('Emoji').className).toContain('hidden');
  });

  it('offers them where the operator answers', async () => {
    open();
    expect(await screen.findByLabelText('Attach file')).toBeTruthy();
    expect(screen.getByLabelText('Record voice message')).toBeTruthy();
    expect(screen.getByLabelText('Emoji').className).not.toContain('hidden');
  });

  it('offers none while it is not known', async () => {
    net.conversation = null;
    open();
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(screen.queryByLabelText('Attach file')).toBeNull();
    expect(screen.queryByLabelText('Record voice message')).toBeNull();
  });
});

describe('a reply that is not sent', () => {
  it('is back with its file, says so, and goes again as the same message', async () => {
    open();
    await screen.findByLabelText('Attach file');
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    await act(async () => { fireEvent.change(input, { target: { files: [new File(['x'], 'plan.png', { type: 'image/png' })] } }); });
    await screen.findByAltText('plan.png');
    type('the plan you asked for');
    await send();
    expect(sent(0)).toMatchObject({ body: 'the plan you asked for', attachment_id: 'att-1' });
    expect(box().value).toBe('');

    await act(async () => { net.sends[0].fail('bad gateway'); });
    await waitFor(() => expect(box().value).toBe('the plan you asked for'));
    expect(screen.getByAltText('plan.png')).toBeTruthy();
    expect(toastSpy).toHaveBeenCalledWith(expect.objectContaining({ title: 'inbox.replyRefused.notSentTo', variant: 'destructive' }));

    await send();
    expect(sent(1)).toEqual(sent(0));
    await act(async () => { net.sends[1].ok(); });
    expect(box().value).toBe('');
    expect(screen.queryByAltText('plan.png')).toBeNull();
  });

  it('is told and kept for its conversation also when the operator has left the screen', async () => {
    const view = open();
    await screen.findByLabelText('Attach file');
    type('one moment');
    await send();
    view.unmount();
    await act(async () => { net.sends[0].fail('bad gateway'); });
    expect(toastSpy).toHaveBeenCalledTimes(1);
    open();
    expect(box().value).toBe('one moment');
  });
});

describe('a conversation deleted meanwhile', () => {
  it('is left for the list when every conversation is deleted elsewhere', async () => {
    open();
    await screen.findByText('Mina');
    net.deleted = true;
    act(() => push.event!({ kind: 'conversations_deleted', workspace_id: 'ws-1', conversation_id: null }));
    expect(await screen.findByText('the list', undefined, { timeout: 4000 })).toBeTruthy();
  });

  it('is left when a reply finds it gone, and stays open while it cannot be read', async () => {
    open();
    await screen.findByText('Mina');
    type('hello');
    await send();
    net.conversation = null;
    await act(async () => { net.sends[0].fail('bad gateway'); });
    act(() => push.event!({ kind: 'conversations_deleted', workspace_id: 'ws-1', conversation_id: null }));
    await act(async () => { await new Promise((r) => setTimeout(r, 1500)); });
    expect(screen.getByText('Mina')).toBeTruthy();

    net.deleted = true;
    await send();
    await act(async () => { net.sends[1].fail('Conversation not found in workspace'); });
    expect(await screen.findByText('the list')).toBeTruthy();
    expect(toastSpy).toHaveBeenCalled();
  });
});

describe('what did not go through', () => {
  it('is told under the reply, and in place of the file', async () => {
    net.messages = [
      { id: 'm1', sender_type: 'contact', body: '', created_at: '2026-10-25T09:00:00Z', missing_files: [{ name: 'report.docx', kind: 'file', reason: 'size', limit_mb: 25 }] },
      { id: 'm2', sender_type: 'agent', body: 'Hi', created_at: '2026-10-25T09:01:00Z', metadata: { channel_delivery: 'failed', channel_delivery_error: 'telegram_403' } },
    ];
    open();
    expect((await screen.findByText('report.docx')).closest('[data-inbox="missing-file"]')!.getAttribute('data-reason')).toBe('size');
    expect(document.querySelector('[data-reply-undelivered]')!.textContent).toBe('inbox.notDeliveredLineplugins.errors.provider_refused.title. plugins.errors.provider_refused.body');
  });
});

describe('a long draft', () => {
  afterEach(() => {
    delete (HTMLTextAreaElement.prototype as { scrollHeight?: number }).scrollHeight;
    vi.unstubAllGlobals();
  });

  it('makes the message box taller, and the thread above it stays at its end', async () => {
    // jsdom has no layout: 20px for each line.
    Object.defineProperty(HTMLTextAreaElement.prototype, 'scrollHeight', { configurable: true, get(this: HTMLTextAreaElement) { return this.value.split('\n').length * 20; } });
    const watched = new Map<Element, () => void>();
    vi.stubGlobal('ResizeObserver', class {
      constructor(private cb: () => void) {}
      observe(el: Element) { watched.set(el, this.cb); }
      disconnect() { /* gone with the page */ }
    });
    const scrolled = vi.fn();
    Element.prototype.scrollTo = scrolled as never;
    open();
    await screen.findByText('Mina');
    type('one\ntwo\nthree');
    expect(box().style.height).toBe('60px');

    const thread = [...watched.keys()].find((el) => el.matches('.overflow-y-auto'))!;
    await act(async () => { await new Promise((r) => setTimeout(r, 100)); });
    scrolled.mockClear();
    act(() => watched.get(thread)!());
    expect(scrolled).toHaveBeenCalledTimes(1);
  });
});
