/**
 * The phone's thread follows the desktop Inbox's rule: while translation is
 * on, a reply is seen in the visitor's language before it is sent, and the
 * visitor's messages read in the operator's.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fakeTranslationServer, outboundView, say, settingsOf } from './fakeTranslationServer';

const net = vi.hoisted(() => ({ sends: [] as Array<{ args: unknown; ok: () => void; fail: (code: string) => void }>, messages: [] as object[] | undefined, row: null as Promise<void> | null }));
vi.mock('@/lib/conversations-api', async (orig) => {
  const actual = await orig<typeof import('@/lib/conversations-api')>();
  return {
    ...actual,
    conversationsApi: {
      ...actual.conversationsApi,
      list: async () => ({ conversations: [] }),
      getConversation: async () => { await net.row; return ({ conversation: { id: 'c-1', status: 'open', ai_state: null, metadata: {}, contacts: { id: 'p-1', name: 'Anna', email: null } } }); },
      sendMessage: (args: unknown) => new Promise((resolve, reject) => {
        net.sends.push({ args, ok: () => resolve({ ok: true }), fail: (code) => reject(Object.assign(new Error(code), { code })) });
      }),
    },
  };
});
vi.mock('@/i18n', async () => {
  const { say: t } = await import('./fakeTranslationServer');
  return { useTranslation: () => ({ t, dir: 'rtl', locale: 'en' }) };
});
vi.mock('@/features/auth/AuthContext', () => ({ useAuth: () => ({ user: { id: 'me' } }) }));
vi.mock('@/hooks/useWorkspace', () => ({ useCurrentWorkspace: () => ({ id: 'ws-1', slug: 'shop', name: 'Shop' }) }));
vi.mock('@/hooks/useInboxRealtime', () => ({ useInboxRealtime: () => undefined }));
vi.mock('@/realtime/keepSubscribed', () => ({ keepSubscribed: () => () => undefined }));
vi.mock('@/hooks/use-toast', () => ({ toast: () => undefined, useToast: () => ({ toast: () => undefined, toasts: [] }) }));
vi.mock('@/lib/toast', () => ({ toast: { success: () => undefined, error: () => undefined } }));
vi.mock('@/hooks/useVisitorNetwork', async (orig) => ({ ...(await orig<Record<string, unknown>>()), addVisitorNetwork: async () => undefined }));
vi.mock('@/hooks/useConversations', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  useConversationMessages: () => ({ data: net.messages, isLoading: false }),
  useMarkConversationSeen: () => ({ mutate: () => undefined }),
}));
const { default: MobileConversationPage } = await import('@/mobile/MobileConversationPage');
const { clearComposerDrafts } = await import('@/lib/composerDrafts');

const server = fakeTranslationServer();
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 5)); });
const box = () => [...document.querySelectorAll('textarea')].at(-1) as HTMLTextAreaElement;
const card = () => document.querySelector('[data-translation="preview"]') as HTMLElement | null;
const tap = async (name: string) => { fireEvent.click(screen.getAllByRole('button', { name }).at(-1)!); await settle(); };

async function open(loaded = true) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={['/shop/inbox/c-1']}>
        <Routes><Route path="/:slug/inbox/:conversationId" element={<MobileConversationPage />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  if (loaded) await screen.findByText('Anna');
}

beforeEach(() => {
  net.sends.length = 0;
  net.row = null;
  net.messages = [{ id: 'm1', body: 'Wo ist meine Bestellung?', sender_type: 'contact', created_at: '2026-10-25T09:00:00Z', metadata: {} }];
  server.reset();
  server.settings['c-1'] = settingsOf();
  clearComposerDrafts();
  localStorage.clear();
  vi.stubGlobal('fetch', server.fetch);
  Element.prototype.scrollTo = (() => undefined) as never;
});
afterEach(async () => {
  cleanup();
  clearComposerDrafts();
  // Sends of a conversation go one after the other, whatever page is open.
  net.sends.forEach((one) => one.ok());
  await settle();
  vi.unstubAllGlobals();
});

it('reads the visitor in the operator’s language, and sends a reply only after it was seen in theirs', async () => {
  await open();
  expect(await screen.findByText('[tr] m1')).toBeTruthy();
  fireEvent.change(box(), { target: { value: 'Yolda.' } });
  await tap(say('messageTranslation.preview.preview'));
  expect(net.sends).toHaveLength(0);
  expect((within(card()!).getByRole('textbox') as HTMLTextAreaElement).value).toBe('[de] Yolda.');
  await act(async () => { fireEvent.click(within(card()!).getByRole('button', { name: 'Send translation' })); });
  await settle();
  expect(net.sends[0].args).toMatchObject({ body: '[de] Yolda.', translation: { id: expect.any(String) } });
  expect(card()).toBeNull();

  // Refused: the operator's own words are back, with what the visitor would have read.
  await act(async () => { net.sends[0].fail('bad gateway'); });
  await settle();
  expect(box().value).toBe('Yolda.');
  await tap('Send translation');
  expect(net.sends[1].args).toEqual(net.sends[0].args);
});

it('shows the operator’s language with the other text small under it, in both ways, and one at a time for who chose it', async () => {
  net.messages!.push({
    id: 'm2', body: 'Unterwegs.', sender_type: 'agent', sender_id: 'me', created_at: '2026-10-25T09:01:00Z', metadata: {}, translation: outboundView('Yolda.'),
  });
  await open();
  await screen.findByText('[tr] m1');
  const bubbles = () => [...document.querySelectorAll('[data-translation="bubble"]')].map((one) => [...one.querySelectorAll('p')].map((p) => [p.textContent, p.lang, /text-\[(\d+)px\]/.exec(p.className)![1]]));
  expect(bubbles()).toEqual([
    [['[tr] m1', 'tr', '15'], ['Wo ist meine Bestellung?', 'de', '13']],
    [['Yolda.', 'tr', '15'], ['Unterwegs.', 'de', '13']],
  ]);
  fireEvent.keyDown(screen.getByRole('button', { name: /Language you read: Turkish/ }), { key: 'Enter' });
  fireEvent.click(await screen.findByRole('menuitemcheckbox', { name: say('messageTranslation.bar.bothTexts') }));
  await waitFor(() => expect(bubbles()).toEqual([[['[tr] m1', 'tr', '15']], [['Unterwegs.', 'de', '15']]]));
});

it('a failed translation sends nothing by itself', async () => {
  server.routes['POST /preview'] = () => ({ body: { translation: outboundView('Yolda.', { status: 'failed', text: null, error: 'ai_unavailable' }) } });
  await open();
  await screen.findByText('[tr] m1');
  fireEvent.change(box(), { target: { value: 'Yolda.' } });
  await tap(say('messageTranslation.preview.preview'));
  expect(card()!.dataset.translationState).toBe('failed');
  expect(net.sends).toHaveLength(0);
  await act(async () => { fireEvent.click(within(card()!).getByRole('button', { name: 'Send original' })); });
  await waitFor(() => expect(net.sends).toHaveLength(1));
  expect(net.sends[0].args).toMatchObject({ body: 'Yolda.' });
  expect(net.sends[0].args).not.toHaveProperty('translation');
});

it('where it is off there is only the quiet button, and a reply goes at once', async () => {
  server.settings['c-1'] = settingsOf({ enabled: false });
  await open();
  expect(await screen.findByRole('button', { name: say('messageTranslation.bar.translateTip') })).toBeTruthy();
  fireEvent.change(box(), { target: { value: 'Yolda.' } });
  await tap(say('inbox.send'));
  expect(net.sends[0].args).toMatchObject({ body: 'Yolda.' });
  expect(net.sends[0].args).not.toHaveProperty('translation');
  expect(server.of('POST /preview')).toEqual([]);
});

it('while the conversation itself is still being read, a reply is not sent unseen', async () => {
  let arrive!: () => void;
  net.row = new Promise((resolve) => { arrive = resolve; });
  await open(false);
  await settle();
  fireEvent.change(box(), { target: { value: 'Yolda.' } });
  await settle();
  await tap(say('messageTranslation.preview.preview'));
  expect(net.sends).toHaveLength(0);
  expect(card()!.dataset.translationState).toBe('ready');
  arrive();
  await screen.findByText('Anna');
});

it('the focus goes back to the box after a key, and stays where it is after a tap', async () => {
  await open();
  await screen.findByText('[tr] m1');
  for (const [detail, back] of [[1, false], [0, true]] as const) {
    fireEvent.change(box(), { target: { value: `Yolda ${detail}` } });
    await tap(say('messageTranslation.preview.preview'));
    const close = within(card()!).getByRole('button', { name: 'Close' });
    act(() => close.focus());
    await act(async () => { fireEvent.click(close, { detail }); });
    expect(document.activeElement === box()).toBe(back);
  }
});
