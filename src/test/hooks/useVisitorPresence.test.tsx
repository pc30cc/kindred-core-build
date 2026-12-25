/**
 * The Inbox's presence dot shows what the server answered. The server already
 * asks realtime first and ages the stored status itself, so an old
 * `updated_at` never turns a connected visitor "offline" in the browser.
 */
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useVisitorPresenceForConversation } from '@/hooks/useVisitorPresence';

async function statusFor(body: unknown) {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body), { status: 200 })));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const { result, unmount } = renderHook(() => useVisitorPresenceForConversation('ws', 'conv'), { wrapper });
  await waitFor(() => expect(result.current.data).toBeTruthy());
  const data = result.current.data!;
  unmount();
  client.clear();
  return data;
}

afterEach(() => vi.unstubAllGlobals());

describe('the presence of a conversation’s visitor', () => {
  const anHourAgo = new Date(Date.now() - 3_600_000).toISOString();

  it('stays online for a visitor who has been reading one page for an hour', async () => {
    expect(await statusFor({ status: 'online', current_page: 'https://shop.example/a', updated_at: anHourAgo }))
      .toEqual({ status: 'online', current_page: 'https://shop.example/a', updated_at: anHourAgo });
  });

  it('is online for a connected visitor without a stored row', async () => {
    expect((await statusFor({ status: 'online', current_page: null, updated_at: null })).status).toBe('online');
  });

  it.each(['idle', 'offline', 'unknown'])('is %s when the server says so', async (status) => {
    expect((await statusFor({ status, current_page: null, updated_at: new Date().toISOString() })).status).toBe(status);
  });
});
