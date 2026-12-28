/**
 * The workspace's forms in the phone's thread (src/mobile/MobileConversationPage.tsx),
 * by the desktop inbox's rule: what this chat's visitor filled in, before the
 * chat too, and a form sent to them; only in the website's chat, only where
 * the operator answers, only with the plan.
 */
import { beforeEach, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';
import { widgetFormsEn as W } from '@/i18n/widgetForms';
import type { FormSubmission } from '@/lib/widget-forms-api';
import { F1, WS, aForm, fakeServer, sent, server } from './harness';

const chat = vi.hoisted(() => ({
  row: {} as Record<string, unknown>,
  messages: [] as Array<Record<string, unknown>>,
  toasts: [] as Array<{ title: string; description?: string }>,
}));
vi.mock('@/lib/conversations-api', async (original) => {
  const actual = await original<typeof import('@/lib/conversations-api')>();
  return { ...actual, conversationsApi: { ...actual.conversationsApi, list: async () => ({ conversations: [] }), getConversation: async () => ({ conversation: chat.row }) } };
});
vi.mock('@/hooks/useConversations', async (original) => ({
  ...await original<object>(),
  useConversationMessages: () => ({ data: chat.messages, isLoading: false }),
  useMarkConversationSeen: () => ({ mutate: () => undefined }),
}));
vi.mock('@/features/auth/AuthContext', () => ({ useAuth: () => ({ user: { id: 'me' } }) }));
vi.mock('@/hooks/useWorkspace', () => ({ useCurrentWorkspace: () => ({ id: '55555555-5555-4555-8555-555555555555', slug: 'shop', name: 'Shop' }) }));
vi.mock('@/hooks/useInboxRealtime', () => ({ useInboxRealtime: () => undefined }));
vi.mock('@/realtime/keepSubscribed', () => ({ keepSubscribed: () => () => undefined }));
vi.mock('@/hooks/useVisitorNetwork', async (original) => ({ ...await original<object>(), addVisitorNetwork: async () => undefined }));
vi.mock('@/lib/toast', () => ({ toast: { success: () => undefined, error: (title: string, more: object) => chat.toasts.push({ title, ...more }) } }));

const { default: MobileConversationPage } = await import('@/mobile/MobileConversationPage');
const { clearComposerDrafts } = await import('@/lib/composerDrafts');
const { clearEffectiveEntitlementsCache } = await import('@/hooks/useEntitlements');

fakeServer();
const C = '22222222-2222-4222-8222-222222222222';
function open() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 } } });
  const tree = () => (
    <QueryClientProvider client={client}>
      <I18nProvider initialLocale="en">
        <MemoryRouter initialEntries={[`/shop/inbox/${C}`]}>
          <Routes><Route path="/:slug/inbox/:conversationId" element={<MobileConversationPage />} /></Routes>
        </MemoryRouter>
      </I18nProvider>
    </QueryClientProvider>
  );
  const view = render(tree());
  return { again: () => view.rerender(tree()) };
}
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });
const formButton = () => screen.queryByRole('button', { name: W.send.button });
const box = () => document.querySelector('textarea')!;
const openMenu = () => fireEvent.keyDown(screen.getByRole('button', { name: 'Actions' }), { key: 'Enter' });
async function choose() {
  fireEvent.keyDown(formButton()!, { key: 'Enter' });
  await waitFor(() => expect(document.querySelector('[data-send-form-id]')).not.toBeNull());
  await act(async () => { fireEvent.click(document.querySelector('[data-send-form-id]')!); });
}
const answered = (patch: Partial<FormSubmission> = {}): FormSubmission => ({
  id: 's1', form_id: F1, form_name: 'Return request', placement: 'prechat', language: 'en', revision: 1, conversation_id: C, message_id: null,
  answers: [{ field: 'aaaaaaaa', type: 'short_text', label: 'Order number', value: 'A-12' }],
  created_at: '2026-12-26T10:00:00.000Z', updated_at: '2026-12-26T10:00:00.000Z', ...patch,
});

beforeEach(() => {
  chat.row = { id: C, status: 'open', ai_state: null, metadata: {}, contacts: { id: 'p-1', name: 'Anna', email: null } };
  chat.messages = [];
  chat.toasts.length = 0;
  clearComposerDrafts();
  clearEffectiveEntitlementsCache();
  Element.prototype.scrollTo = (() => undefined) as never;
});

it('the menu has what this visitor filled in, before the chat too, and it is read again when the thread gets another form’s answers', async () => {
  // Nobody the workspace knows by name: there is no contact page to look at.
  chat.row = { ...chat.row, contacts: null };
  server.submissions = [answered()];
  const view = open();
  await waitFor(() => expect(sent('GET', '/submissions')).toHaveLength(1));
  expect(sent('GET', '/submissions')[0].url).toContain(`conversation_id=${C}`);
  await settle();
  openMenu();
  fireEvent.click(await screen.findByRole('menuitem', { name: W.answers.title }));
  const sheet = await screen.findByRole('dialog', { name: W.answers.title });
  expect(sheet.textContent).toContain('Order numberA-12');

  server.submissions = [answered({ id: 's2', placement: 'chat', message_id: 'm2', answers: [{ field: 'aaaaaaaa', type: 'short_text', label: 'Order number', value: 'B-7' }] }), ...server.submissions];
  chat.messages = [{ id: 'm2', body: 'Order number: B-7', sender_type: 'contact', created_at: '2026-12-26T11:00:00Z', metadata: { kind: 'form_answers', v: 1, submission_id: 's2' } }];
  view.again();
  await waitFor(() => expect(sheet.textContent).toContain('Order numberB-7'));
});

it('says nothing of answers where there are none', async () => {
  open();
  await waitFor(() => expect(sent('GET', '/submissions')).toHaveLength(1));
  await settle();
  openMenu();
  expect(await screen.findByRole('menuitem', { name: en.inbox.resolve })).toBeTruthy();
  expect(screen.queryByRole('menuitem', { name: W.answers.title })).toBeNull();
});

it('sends a chat form that is on, alone; refused, it says why, and goes again as the same message', async () => {
  server.forms = [aForm(), aForm({ id: 'off', name: 'Off', enabled: false }), aForm({ id: 'pre', placement: 'prechat', name: 'Pre' })];
  open();
  await waitFor(() => expect(formButton()).not.toBeNull());
  server.refuse = { match: /send-message/, status: 404, body: { error: 'form_not_found' } };
  await choose();
  await waitFor(() => expect(chat.toasts).toEqual([expect.objectContaining({ title: W.send.failed, description: W.errors.form_not_found })]));

  // Words in the box take the button's room; they stay when a form goes, and it is still the same try.
  fireEvent.change(box(), { target: { value: 'One moment' } });
  expect(formButton()!.className).toMatch(/(^| )hidden( |$)/);
  fireEvent.change(box(), { target: { value: '' } });
  expect(formButton()!.className).not.toMatch(/(^| )hidden( |$)/);
  server.refuse = { match: /send-message/, status: 200, body: { ok: true } };
  await choose();
  await waitFor(() => expect(sent('POST', '/send-message')).toHaveLength(2));
  const [first, second] = sent('POST', '/send-message').map((r) => r.body!);
  expect(first).toMatchObject({ workspace_id: WS, conversation_id: C, form_id: F1 });
  expect(first).not.toHaveProperty('body');
  expect(first).not.toHaveProperty('attachment_id');
  expect(second.client_message_id).toBe(first.client_message_id);
  await settle();
  expect(chat.toasts).toHaveLength(1);
});

it('a send without an answer is said to be unsure, by the visitor’s name', async () => {
  server.forms = [aForm()];
  open();
  await waitFor(() => expect(formButton()).not.toBeNull());
  server.refuse = { match: /send-message/, status: 502, body: null };
  await choose();
  await waitFor(() => expect(chat.toasts).toHaveLength(1));
  expect(chat.toasts[0].title.replace(/[\u2066-\u2069]/g, '')).toContain('Anna');
  expect(chat.toasts[0].title).not.toBe(W.send.failed);
});

it.each([
  ['the plan does not have forms', () => { server.plan = false; }],
  ['the AI answers', () => { chat.row = { ...chat.row, metadata: { ai_state: 'ai_managed' } }; }],
  ['the customer writes from another channel', () => { chat.row = { ...chat.row, metadata: { channel: 'telegram' } }; }],
])('offers no form while %s', async (_why, set) => {
  server.forms = [aForm()];
  server.submissions = [answered()];
  set();
  open();
  await screen.findByText('Anna');
  await waitFor(() => expect(sent('GET', '/effective').length).toBeGreaterThan(0));
  await settle();
  expect(formButton()).toBeNull();
  expect(sent('GET', '/submissions')).toHaveLength((chat.row.metadata as { channel?: string }).channel ? 0 : 1);
});
