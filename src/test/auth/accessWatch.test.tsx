/**
 * An open page follows its person's access: a request answered 401 has the
 * session asked for, and a refusal about the membership or the role has the
 * workspace's rights read again. Once per window, however many are refused.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import type { AuthProvider } from '@/types/providers';
import en from '@/i18n/locales/en';
import fa from '@/i18n/locales/fa';
import tr from '@/i18n/locales/tr';

vi.mock('@/i18n', () => ({ useTranslation: () => ({ t: (k: string) => k, locale: 'en', dir: 'ltr' }) }));
vi.mock('@/hooks/useEntitlements', () => ({
  refreshEffectiveEntitlements: vi.fn(async () => undefined), clearEffectiveEntitlementsCache: vi.fn(),
}));

import { doubtAccess, installAccessWatch, noticeAnswer, onAccessDoubt } from '@/lib/accessWatch';
import { AuthContextProvider, useAuth } from '@/features/auth/AuthContext';
import { IdentityCacheBoundary } from '@/features/auth/IdentityCacheBoundary';
import { useWorkspaceAccess } from '@/hooks/useWorkspaceAccess';
import { WorkspaceAccessNotice } from '@/features/workspace/WorkspaceAccessNotice';
import { composerDraft, updateComposerDraft } from '@/lib/composerDrafts';

const json = (status: number, body: unknown = {}) => new Response(JSON.stringify(body), { status });
const refused = (error: string) => json(403, { error });
const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('what an answer says about access', () => {
  it('a 401 doubts the session, a refusal of the member doubts the rights, other answers nothing', async () => {
    const session = vi.fn();
    const rights = vi.fn();
    const off = [onAccessDoubt('session', session), onAccessDoubt('rights', rights)];
    await noticeAnswer('/api/contacts', json(200));
    await noticeAnswer('/api/contacts', json(500));
    await noticeAnswer('/api/seo', refused('feature_not_available'));
    await noticeAnswer('https://elsewhere.example/api/x', json(401));
    await noticeAnswer('/api/auth/login', json(401));
    expect(session).not.toHaveBeenCalled();
    expect(rights).not.toHaveBeenCalled();
    await noticeAnswer('/api/contacts', json(401));
    expect(session).toHaveBeenCalledTimes(1);
    const answer = refused('membership_suspended');
    await noticeAnswer('/api/contacts', answer);
    expect(rights).toHaveBeenCalledTimes(1);
    // The caller still reads its own answer.
    expect(await answer.json()).toEqual({ error: 'membership_suspended' });
    off.forEach((o) => o());
  });

  it('the reads that answer a doubt raise none', async () => {
    const rights = vi.fn();
    const off = onAccessDoubt('rights', rights);
    await noticeAnswer('/api/workspaces/ws-1/role', refused('membership_suspended'));
    await noticeAnswer('/api/workspace-members/me?workspaceId=ws-1', refused('Not a workspace member'));
    expect(rights).not.toHaveBeenCalled();
    off();
  });

  it('many refusals ask once now and once at the end of the window', () => {
    const rights = vi.fn();
    const off = onAccessDoubt('rights', rights);
    for (let i = 0; i < 20; i += 1) doubtAccess('rights');
    expect(rights).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(60_000);
    expect(rights).toHaveBeenCalledTimes(2);
    off();
  });
});

describe('the page\'s own fetch', () => {
  it('hands each caller its answer or failure unchanged, and its answers are looked at', async () => {
    const answer = json(401, { error: 'x' });
    const failed = new TypeError('Failed to fetch');
    const real = vi.fn(async (url: string) => { if (url === '/api/down') throw failed; return answer; });
    vi.stubGlobal('fetch', real);
    installAccessWatch();
    const session = vi.fn();
    const off = onAccessDoubt('session', session);
    await expect(window.fetch('/api/down')).rejects.toBe(failed);
    expect(session).not.toHaveBeenCalled();
    const init = { method: 'POST' };
    const got = await window.fetch('/api/contacts', init);
    expect(got).toBe(answer);
    expect(await got.json()).toEqual({ error: 'x' });
    expect(real).toHaveBeenLastCalledWith('/api/contacts', init);
    expect(session).toHaveBeenCalledTimes(1);
    off();
  });
});

describe('a session that ended', () => {
  let onServer: string | null | undefined;
  const asked = vi.fn(async () => onServer);
  const provider = (userId: string): AuthProvider => ({
    signUp: vi.fn(), signIn: vi.fn(), resetPasswordRequest: vi.fn(), updatePassword: vi.fn(),
    signOut: vi.fn(async () => ({ error: null })),
    getSession: async () => ({ user: { id: userId, email: '', emailVerified: true, metadata: {}, createdAt: '' }, accessToken: 'cookie' }),
    onAuthStateChange: () => () => undefined,
    currentUserId: asked,
  } as unknown as AuthProvider);
  function Shown() {
    const { user, signOut } = useAuth();
    return <button onClick={() => void signOut()}>{user?.id ?? 'nobody'}</button>;
  }
  const open = async () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <AuthContextProvider provider={provider('ann')}><IdentityCacheBoundary><Shown /></IdentityCacheBoundary></AuthContextProvider>
      </QueryClientProvider>,
    );
    await settle();
  };
  beforeEach(() => {
    asked.mockClear();
    updateComposerDraft('conv-1', (now) => ({ ...now, text: 'half a reply' }));
  });

  it('leaves the panel on a 401, and keeps what was being written for the person\'s return', async () => {
    await open();
    onServer = null;
    await act(async () => { await noticeAnswer('/api/contacts', json(401)); });
    expect(asked).toHaveBeenCalledTimes(1);
    expect(screen.getByText('nobody')).toBeTruthy();
    expect(composerDraft('conv-1').text).toBe('half a reply');
  });

  it('stays when the server says the same person, or cannot be asked', async () => {
    await open();
    for (onServer of ['ann', undefined]) {
      await act(async () => { await noticeAnswer('/api/contacts', json(401)); await vi.advanceTimersByTimeAsync(60_000); });
      expect(screen.getByText('ann')).toBeTruthy();
    }
  });

  it('the person\'s own sign-out drops what was being written', async () => {
    await open();
    await act(async () => { screen.getByText('ann').click(); await vi.advanceTimersByTimeAsync(0); });
    expect(screen.getByText('nobody')).toBeTruthy();
    expect(composerDraft('conv-1').text).toBe('');
  });
});

describe('a workspace the person no longer has', () => {
  const WS = { id: 'ws-1', slug: 'shop', name: 'Shop' };
  let seat: Response;
  const Probe = ({ list }: { list: typeof WS[] }) => {
    const workspace = list.find((w) => w.slug === 'shop') ?? null;
    const { lost } = useWorkspaceAccess({ workspace, workspaces: list, notFound: !workspace, slug: 'shop' });
    return <p>{lost ?? 'open'}</p>;
  };
  const shell = async (list: typeof WS[]) => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    vi.stubGlobal('fetch', vi.fn(async () => seat.clone()));
    const ui = (l: typeof WS[]) => <QueryClientProvider client={client}><Probe list={l} /></QueryClientProvider>;
    const view = render(ui(list));
    await settle();
    return { client, relist: async (l: typeof WS[]) => { view.rerender(ui(l)); await settle(); } };
  };

  it('is suspended while the page is open, and comes back by itself', async () => {
    seat = json(200, { user_id: 'u', role: 'agent', seat_locked: false });
    await shell([WS]);
    expect(screen.getByText('open')).toBeTruthy();
    seat = refused('membership_suspended');
    act(() => doubtAccess('rights'));
    await settle();
    expect(screen.getByText('suspended')).toBeTruthy();
    // A failed read says nothing new.
    seat = json(500);
    await act(async () => { await vi.advanceTimersByTimeAsync(61_000); });
    expect(screen.getByText('suspended')).toBeTruthy();
    seat = json(200, { user_id: 'u', role: 'agent', seat_locked: false });
    await act(async () => { await vi.advanceTimersByTimeAsync(61_000); });
    expect(screen.getByText('open')).toBeTruthy();
  });

  it('has its role read again when the rights are in doubt', async () => {
    seat = json(200, { user_id: 'u', role: 'admin', seat_locked: false });
    const { client } = await shell([WS]);
    client.setQueryData(['workspace-role', 'ws-1', 'u'], 'admin');
    act(() => doubtAccess('rights'));
    expect(client.getQueryState(['workspace-role', 'ws-1', 'u'])?.isInvalidated).toBe(true);
  });

  it('is one they were taken out of when it leaves the list, a wrong address when it was never there', async () => {
    seat = json(200, { user_id: 'u', role: 'agent', seat_locked: false });
    const { relist } = await shell([WS]);
    await relist([{ id: 'ws-2', slug: 'other', name: 'Other' }]);
    expect(screen.getByText('removed')).toBeTruthy();
    cleanup();
    await shell([]);
    expect(screen.getByText('open')).toBeTruthy();
  });

  it('is said on one page, with the other workspaces and the sign-out', () => {
    render(<MemoryRouter><WorkspaceAccessNotice lost="suspended" name="Shop" others={[{ id: 'ws-2', slug: 'other', name: 'Other' }]} /></MemoryRouter>);
    expect(screen.getByTestId('workspace-access-suspended')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Other' }).getAttribute('href')).toBe('/other');
    expect(screen.getByRole('button', { name: 'workspaceRedirect.signOut' })).toBeTruthy();
    for (const m of [en, fa, tr]) for (const text of Object.values(m.workspaceAccess)) expect(text).toBeTruthy();
  });
});
