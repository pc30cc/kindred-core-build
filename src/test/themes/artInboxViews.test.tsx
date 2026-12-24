/**
 * The Art menus' inbox views (src/themes/art/shell/useArtNav.ts): the view
 * that is open is the only one marked as current. A channel's inbox and the
 * website-widget inbox are views of their own, not "Open".
 *
 * @vitest-environment jsdom
 */
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

vi.mock('@/i18n', () => ({ useTranslation: () => ({ t: (k: string) => k, locale: 'en', dir: 'ltr' }) }));
vi.mock('@/hooks/useWorkspace', () => ({
  useActiveWorkspace: () => ({ workspace: { id: 'ws-1' } }),
  useWorkspacePath: () => (p: string) => `/shop${p}`,
}));
vi.mock('@/hooks/useAdmin', () => ({ useIsGlobalAdmin: () => ({ data: false }) }));
vi.mock('@/hooks/useConversations', () => ({
  useInboxCounts: () => ({ data: {} }), useInboxTabCounts: () => ({ data: {} }), useInboxUnread: () => ({ data: {} }),
}));
vi.mock('@/hooks/useTeamChat', () => ({ useColleagues: () => ({ data: undefined }), useTeamNews: () => true }));
vi.mock('@/hooks/useWorkspaceSections', () => ({
  useWorkspaceSections: () => ({ ready: true, roleKnown: true, isAdmin: true, plan: {}, visible: () => true }),
}));
vi.mock('@/lib/planAccess', () => ({
  aiQueueVisible: () => true, channelInboxVisible: () => true, colleaguesQueueVisible: () => true,
  needsHumanQueueVisible: () => true, teamChatPageVisible: () => true, teamNewsVisible: () => true,
}));
vi.mock('@/lib/plugins-api', () => ({ pluginsApi: { catalog: async () => ({ items: [{ id: 'p1', slug: 'telegram' }] }) } }));

const { useArtNav } = await import('@/themes/art/shell/useArtNav');

async function currentViews(path: string): Promise<string[]> {
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}><MemoryRouter initialEntries={[path]}>{children}</MemoryRouter></QueryClientProvider>
  );
  const { result } = renderHook(() => useArtNav(), { wrapper });
  await waitFor(() => expect(result.current.queues.some((q) => q.key === 'channel:telegram')).toBe(true));
  return [...result.current.inboxTabs, ...result.current.queues].filter((v) => v.active).map((v) => v.key);
}

it('gives the Inbox entry the colleagues\' own mark, beside its count', () => {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={new QueryClient()}><MemoryRouter initialEntries={['/shop']}>{children}</MemoryRouter></QueryClientProvider>
  );
  const { result } = renderHook(() => useArtNav(), { wrapper });
  expect(result.current.primary.filter((i) => i.teamNews)).toMatchObject([{ key: 'inbox', badge: 0, teamNews: 'notifications.teamMessage' }]);
});

describe('the inbox view marked as current', () => {
  it.each([
    ['/shop/inbox', ['open']],
    ['/shop/inbox?status=open', ['open']],
    ['/shop/inbox?channel=telegram', ['channel:telegram']],
    ['/shop/inbox?status=pending', ['pending']],
    ['/shop/inbox?filter=needs_human', ['needs_human']],
    ['/shop/inbox/widget-bridge', []],
  ])('%s', async (path, views) => {
    expect(await currentViews(path)).toEqual(views);
  });
});
