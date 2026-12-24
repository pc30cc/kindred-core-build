/**
 * The team chat's colleague list: a role is a word of the panel's language,
 * and a search nobody matches says that, not that there are no colleagues.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nProvider } from '@/i18n';
import fa from '@/i18n/locales/fa';

vi.mock('@/features/auth/AuthContext', () => ({ useAuth: () => ({ user: { id: 'me' } }) }));
vi.mock('@/hooks/useWorkspace', () => ({ useCurrentWorkspace: () => ({ id: 'ws-1' }) }));
vi.mock('@/hooks/useTeamPresence', () => ({ useTeamPresence: () => ({ data: undefined }), presenceMap: () => new Map() }));
vi.mock('@/components/inbox/EmojiPicker', () => ({ EmojiPicker: () => null }));
vi.mock('@/hooks/useEntitlements', () => ({ usePlanAccess: () => ({ status: 'ready', feature: () => false }) }));
vi.mock('@/features/teamCalls/teamCallState', () => ({ useTeamCall: () => null }));

const { default: TeamChatPanel } = await import('@/components/inbox/TeamChatPanel');

let colleagues: unknown[];
beforeEach(() => {
  colleagues = [['ana', 'support_agent'], ['Omid', 'seo_manager']].map(([name, role]) => (
    { user_id: name, role, full_name: name, email: null, avatar_url: null, unread: 0, last_message: null }
  ));
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ colleagues, total_unread: 0, me: 'me' }))));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const mount = () => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <I18nProvider initialLocale="fa" initialTranslations={fa}><TeamChatPanel /></I18nProvider>
  </QueryClientProvider>,
);

it('names a role in the panel\'s language', async () => {
  const { container } = mount();
  await screen.findByText('ana');
  expect(container.textContent).toContain(fa.invitations.roles.support_agent);
  expect(container.textContent).toContain(fa.invitations.roles.seo_manager);
  expect(container.textContent).not.toMatch(/support_agent|seo_manager/);
});

it('a search nobody matches says so; without colleagues it invites', async () => {
  mount();
  await screen.findByText('ana');
  fireEvent.change(screen.getByPlaceholderText(fa.inbox.searchColleagues), { target: { value: 'zzz' } });
  expect(screen.getByRole('status').textContent).toBe(fa.inbox.noColleagueMatches.replace('{{query}}', 'zzz'));
  expect(screen.queryByText(fa.inbox.noColleagues)).toBeNull();
  cleanup();
  colleagues = [];
  mount();
  expect(await screen.findByText(fa.inbox.noColleagues)).toBeTruthy();
});
