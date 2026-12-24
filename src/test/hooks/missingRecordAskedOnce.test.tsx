/**
 * A record that is not there is asked for once. A client's error carries the
 * answer's status, which is how shouldRetryQuery knows a 4xx from a failure;
 * and a page that reads by itself does not read again because its texts
 * changed (the platform's name and the language arrive while it loads).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, renderHook, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';
import { shouldRetryQuery } from '@/lib/queryRetry';
import { setPlatformBrand } from '@/lib/brand';

vi.mock('@/hooks/useWorkspace', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useActiveWorkspace: () => ({ workspace: { id: 'ws1', slug: 'acme' } }),
}));
vi.mock('@/features/auth/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u1' } }) }));
vi.mock('@/realtime', () => ({ resolveClientRealtimeProvider: vi.fn(async () => null) }));

const { default: ReceiptPage } = await import('@/pages/app/billing/account/ReceiptPage');
const { conversationsApi } = await import('@/lib/conversations-api');
const { cannedResponsesApi } = await import('@/lib/canned-responses-api');
const { contactsApi } = await import('@/lib/contacts-api');
const { useContactConversations } = await import('@/hooks/useContacts');
const { useWorkspaces } = await import('@/hooks/useWorkspace');

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function refuse(status: number) {
  const fetchMock = vi.fn(async (_url: string) => ({ ok: false, status, statusText: '', json: async () => ({ error: 'not_found' }) }));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}
const settle = (ms = 30) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });

describe('a record that is not there', () => {
  it('a receipt is read once, whatever texts arrive meanwhile', async () => {
    const fetchMock = refuse(404);
    render(
      <I18nProvider initialLocale="en" initialTranslations={en}>
        <MemoryRouter initialEntries={['/acme/billing/receipts/r1']} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
          <Routes><Route path="/:slug/billing/receipts/:ledgerId" element={<ReceiptPage />} /></Routes>
        </MemoryRouter>
      </I18nProvider>,
    );
    await screen.findByText(en.billing.account.receipt.notFound);
    for (const name of ['Name one', 'Name two']) {
      act(() => { setPlatformBrand({ edition: 'international', localized: [{ locale: 'en', platform_name: name }] }); });
      await settle();
    }
    expect(fetchMock.mock.calls.filter(([url]) => String(url).includes('/receipts/'))).toHaveLength(1);
    expect(screen.getByText(en.billing.account.receipt.notFound)).toBeTruthy();
  });

  it.each([
    ['a conversation', () => conversationsApi.getConversation('ws1', 'c1')],
    ['a thread', () => conversationsApi.getMessages('c1')],
    ['the saved replies', () => cannedResponsesApi.list({ workspace_id: 'ws1' } as unknown as Parameters<typeof cannedResponsesApi.list>[0])],
    ["a contact's conversations", () => contactsApi.getConversations('k1')],
  ])('%s: a 404 is an answer, a 503 is tried again', async (_what, read) => {
    refuse(404);
    expect(shouldRetryQuery(0, await read().catch((e: unknown) => e))).toBe(false);
    refuse(503);
    expect(shouldRetryQuery(0, await read().catch((e: unknown) => e))).toBe(true);
  });

  it.each([
    ["a contact's conversations", () => useContactConversations('k1')],
    ['the workspaces of an ended session', () => useWorkspaces()],
  ])('the query of %s stops at the first refusal', async (_what, hook) => {
    const fetchMock = refuse(401);
    const client = new QueryClient({ defaultOptions: { queries: { retry: shouldRetryQuery, retryDelay: 1 } } });
    const { result } = renderHook<{ isError: boolean }, unknown>(hook, {
      wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
    });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
