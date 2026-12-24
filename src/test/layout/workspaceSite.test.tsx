/**
 * The workspace menu of both shells names and links the workspace's own
 * website. Without a domain there is no link: the slug is no address, and a
 * member's own website is not the workspace's. And the phone's bottom bar is
 * 60px of tabs above the home indicator, the height the pages leave free.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { planAccessOf, sectionVisible, type AppSection } from '@/lib/planAccess';

const ws = vi.hoisted(() => ({ website: null as string | null, primary: null as string | null }));

vi.mock('@/i18n', () => ({
  useTranslation: () => ({ t: (k: string) => k, dir: 'ltr', locale: 'en' }),
  useI18n: () => ({ locale: 'en', setLocale: () => {} }),
}));
vi.mock('@/hooks/usePlatformRegion', () => ({
  usePlatformRegion: () => ({ allowedLocales: ['en'], canSwitchLanguage: false }),
  usePanelLanguages: () => ({ locales: ['en'], defaultLocale: 'en', switcher: false, ready: true }),
}));
vi.mock('@/features/auth/AuthContext', () => ({ useAuth: () => ({ user: { id: 'me', email: 'me@example.com' }, signOut: async () => {} }) }));
vi.mock('@/hooks/useAdmin', () => ({ useIsGlobalAdmin: () => ({ data: false }) }));
vi.mock('@/features/branding/BrandingContext', () => ({ useBrandingContext: () => ({ platformName: 'Platform' }) }));
vi.mock('@/hooks/useWorkspace', () => ({
  useActiveWorkspace: () => ({ workspace: { id: 'ws-1', slug: 'acme', name: 'Acme', owner_id: 'owner', website_domain: ws.website }, workspaces: [] }),
  useWorkspacePath: () => (p: string) => `/acme${p}`,
}));
vi.mock('@/hooks/useProfile', () => ({ useProfile: () => ({ data: { website_domain: 'member.example' } }) }));
vi.mock('@/hooks/useBranding', () => ({ useBranding: () => ({ data: null }) }));
vi.mock('@/features/workspace/useWorkspaceCapacity', () => ({ useWorkspaceCapacity: () => ({ data: null, isLoading: false }) }));
vi.mock('@/features/workspace/CreateWorkspaceDialog', () => ({ CreateWorkspaceDialog: () => null }));
vi.mock('@/components/layout/PlanStatusBanner', () => ({ PlanStatusBanner: () => null }));
vi.mock('@/features/widget-bridge/hooks', () => ({ useBridgeSettings: () => ({ data: undefined, error: null }) }));
vi.mock('@/hooks/useTeamChat', () => ({ useColleagues: () => ({ data: undefined }), useTeamNews: () => false }));
vi.mock('@/hooks/useConversations', () => ({
  useInboxCounts: () => ({ data: undefined }),
  useInboxUnread: () => ({ data: undefined }),
}));
vi.mock('@/hooks/useWorkspaceSections', () => ({
  useWorkspaceSections: () => {
    const ctx = { plan: planAccessOf(null, false), isAdmin: false, inboxAllowed: true, aiSurface: null, aiAutoAnswer: null, callCenterEnabled: null };
    return { ...ctx, ready: true, roleKnown: true, workspaceId: 'ws-1', visible: (s: AppSection) => sectionVisible(s, ctx) };
  },
}));

const { AppSidebar } = await import('@/components/layout/AppSidebar');
const { ArtWorkspaceSwitcher } = await import('@/themes/art/shell/ArtWorkspaceSwitcher');
const { MobileBottomNav } = await import('@/components/layout/MobileBottomNav');

beforeEach(() => {
  ws.website = null;
  ws.primary = null;
  vi.stubGlobal('fetch', vi.fn(async (url: string) => (url.endsWith('/primary-domain')
    ? new Response(JSON.stringify({ domain: ws.primary }), { status: 200 })
    : new Response('{}', { status: 404 }))));
});
afterEach(() => { cleanup(); localStorage.clear(); vi.unstubAllGlobals(); });

const SHELLS = [
  ['classic', () => <AppSidebar />, () => fireEvent.click(document.querySelector('[data-shell="workspace-mark"]')!.closest('button')!)],
  ['Art', () => <ArtWorkspaceSwitcher isWorkspaceAdmin={false} />, () => fireEvent.keyDown(document.querySelector('[data-shell="workspace-switcher"]')!, { key: 'Enter' })],
] as const;

describe.each(SHELLS)('the %s shell', (_shell, shell, open) => {
  async function sites() {
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter initialEntries={['/acme']}>{shell()}</MemoryRouter>
      </QueryClientProvider>,
    );
    await waitFor(() => expect(fetch).toHaveBeenCalledWith(expect.stringMatching(/primary-domain$/), expect.anything()));
    open();
    await screen.findAllByText('Acme');
    return () => [...document.querySelectorAll('a[target="_blank"]')].map((a) => a.getAttribute('href'));
  }

  it('links the workspace\'s domain', async () => {
    ws.primary = 'shop.example';
    const links = await sites();
    await waitFor(() => expect(links()).toEqual(['https://shop.example']));
  });

  it('links the site the workspaces list names when no primary one is read', async () => {
    ws.website = 'listed.example';
    const links = await sites();
    await waitFor(() => expect(links()).toEqual(['https://listed.example']));
  });

  it('links nothing for a workspace without one', async () => {
    const links = await sites();
    expect(links()).toEqual([]);
    expect(screen.queryByText('member.example')).toBeNull();
  });
});

it('the phone\'s bottom bar is as high as the space the pages leave for it', () => {
  const nav = renderToStaticMarkup(<MemoryRouter><MobileBottomNav onMenuClick={() => {}} /></MemoryRouter>).match(/<nav[^>]*>/)![0];
  expect(nav).toContain('height:calc(60px + env(safe-area-inset-bottom))');
  expect(nav).toContain('padding-bottom:env(safe-area-inset-bottom)');
  expect(nav).not.toMatch(/\bh-\[/);
});
