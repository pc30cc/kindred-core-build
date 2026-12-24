/**
 * The settings page lists saved replies that are switched off, so one can be
 * switched on again; every other list (the composer's picker) asks for the
 * active ones only, and the two never share a cache entry.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';

vi.mock('@/i18n', () => ({ useTranslation: () => ({ t: (key: string) => key, dir: 'ltr', locale: 'en' }) }));
vi.mock('@/hooks/usePlatformRegion', () => ({ usePlatformRegion: () => ({ allowedLocales: ['en'], canSwitchLanguage: false }) }));
vi.mock('@/hooks/useWorkspace', () => ({ useActiveWorkspace: () => ({ workspace: { id: 'ws-1' } }) }));
vi.mock('@/features/auth/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u-1' } }) }));
vi.mock('@/hooks/useWorkspaceRole', () => ({ useWorkspaceRole: () => ({ data: 'owner' }), isWorkspaceAdmin: () => true }));

globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;

const { default: SettingsCannedResponsesPage } = await import('@/pages/app/settings/CannedResponsesPage');
const { useCannedResponses } = await import('@/hooks/useCannedResponses');

/** The server: one reply, listed while active or when inactive ones are asked for. */
const server = { active: true, urls: [] as string[] };

beforeEach(() => {
  server.active = true;
  server.urls = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const row = () => ({
      id: 'r-1', workspace_id: 'ws-1', created_by: 'u-1', locale: 'en', shortcut: 'greeting', title: 'Greeting', body: 'Hello',
      is_active: server.active, usage_count: 0, last_used_at: null, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z',
    });
    if (init?.method === 'PATCH') {
      server.active = JSON.parse(String(init.body)).is_active;
      return new Response(JSON.stringify({ ok: true, item: row() }));
    }
    server.urls.push(String(url));
    const listed = server.active || String(url).includes('include_inactive=true');
    return new Response(JSON.stringify({ ok: true, items: listed ? [row()] : [], locale: 'en' }));
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const wrap = (qc: QueryClient) => ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
const client = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });

describe('saved replies that are switched off', () => {
  it('stay in the settings list, marked inactive, and can be switched on again', async () => {
    render(<SettingsCannedResponsesPage />, { wrapper: wrap(client()) });
    const toggle = await screen.findByRole('switch');
    fireEvent.click(toggle);
    await waitFor(() => expect(screen.getByText('canned.inactive')).toBeTruthy());
    expect(screen.getByText('/greeting')).toBeTruthy();
    fireEvent.click(screen.getByRole('switch'));
    await waitFor(() => expect(screen.queryByText('canned.inactive')).toBeNull());
    expect(server.active).toBe(true);
  });

  it('are not asked for by the picker, and the two lists are cached apart', async () => {
    const qc = client();
    const wrapper = wrap(qc);
    server.active = false;
    const all = renderHook(() => useCannedResponses({ workspaceId: 'ws-1', locale: 'en', includeInactive: true }), { wrapper });
    await waitFor(() => expect(all.result.current.data?.items).toHaveLength(1));
    const active = renderHook(() => useCannedResponses({ workspaceId: 'ws-1', locale: 'en' }), { wrapper });
    await waitFor(() => expect(active.result.current.data?.items).toHaveLength(0));
    expect(server.urls.map((u) => u.includes('include_inactive'))).toEqual([true, false]);
  });
});
