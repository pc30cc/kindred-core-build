/**
 * One browser, one session: when another tab signs out or signs in as somebody
 * else, a tab that still shows the previous person asks the server and follows.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import type { AuthProvider } from '@/types/providers';

const native = vi.hoisted(() => ({ is: false }));
vi.mock('@/lib/native', async (orig) => ({ ...(await orig<object>()), isNativePlatform: () => native.is }));

class FakeChannel {
  static all: FakeChannel[] = [];
  static said: unknown[] = [];
  onmessage: ((e: { data: unknown }) => void) | null = null;
  constructor(public name: string) { FakeChannel.all.push(this); }
  postMessage(data: unknown) { FakeChannel.said.push(data); }
  close() { FakeChannel.all = FakeChannel.all.filter((c) => c !== this); }
  static hear(data: unknown) { for (const c of FakeChannel.all) c.onmessage?.({ data }); }
}

const { AuthContextProvider, useAuth } = await import('@/features/auth/AuthContext');
const { pageReload } = await import('@/features/auth/useSessionAcrossTabs');

/** Whose session the shared cookie holds; undefined: the server cannot be asked. */
let onServer: string | null | undefined;
const asked = vi.fn(async () => onServer);
const reload = vi.fn();

function provider(userId: string | null): AuthProvider {
  return {
    signUp: vi.fn(), signIn: vi.fn(), resetPasswordRequest: vi.fn(), updatePassword: vi.fn(),
    signOut: vi.fn(async () => ({ error: null })),
    getSession: async () => (userId
      ? { user: { id: userId, email: '', emailVerified: true, metadata: {}, createdAt: '' }, accessToken: 'cookie' } : null),
    onAuthStateChange: () => () => undefined,
    currentUserId: asked,
  } as unknown as AuthProvider;
}
function Shown() {
  const { user, sessionEnded, signOut, refreshSession } = useAuth();
  return <><p>{user?.id ?? 'nobody'}</p>{sessionEnded && <p>ended</p>}<button onClick={() => void signOut()}>out</button><button onClick={() => void refreshSession()}>refresh</button></>;
}
async function tab(userId: string | null) {
  render(<AuthContextProvider provider={provider(userId)}><Shown /></AuthContextProvider>);
  await act(async () => { await Promise.resolve(); });
}
const hear = (data: unknown) => act(async () => { FakeChannel.hear(data); });

beforeEach(() => {
  window.localStorage.clear();
  vi.useFakeTimers();
  native.is = false;
  FakeChannel.all = [];
  FakeChannel.said = [];
  asked.mockClear();
  reload.mockClear();
  pageReload.run = reload;
  vi.stubGlobal('BroadcastChannel', FakeChannel);
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('a session shared by every tab', () => {
  it('tells the other tabs whose panel this one shows', async () => {
    await tab('ann');
    expect(FakeChannel.said).toEqual(['ann']);
  });

  it('loads the page again when the session is somebody else\'s now', async () => {
    await tab('ann');
    onServer = 'bob';
    await hear('bob');
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('signs out when nobody is signed in any more', async () => {
    await tab('ann');
    onServer = null;
    await hear(null);
    expect(screen.getByText('nobody')).toBeTruthy();
    expect(reload).not.toHaveBeenCalled();
  });

  it('tells an end of the session from the person\'s own sign-out, in every tab', async () => {
    await tab('ann');
    onServer = null;
    await hear(null);
    expect(screen.getByText('ended')).toBeTruthy();
    cleanup();

    // The button in one tab: neither that tab nor another says that it ended.
    await tab('ann');
    await tab('ann');
    await act(async () => { screen.getAllByText('out')[0].click(); await vi.advanceTimersByTimeAsync(0); });
    await hear(null);
    expect(screen.getAllByText('nobody')).toHaveLength(2);
    expect(screen.queryByText('ended')).toBeNull();
    cleanup();

    // Signed in again, the next end is an end again.
    await tab('ann');
    await hear(null);
    expect(screen.getByText('ended')).toBeTruthy();
  });

  it('a tab that reads its session once more keeps the mark of a sign-out on its way', async () => {
    let answered!: (r: { error: null }) => void;
    const leaving = provider('ann');
    leaving.signOut = vi.fn(() => new Promise<{ error: null }>((resolve) => { answered = resolve; }));
    render(<AuthContextProvider provider={leaving}><Shown /></AuthContextProvider>);
    await tab('ann');
    await act(async () => { screen.getAllByText('out')[0].click(); await vi.advanceTimersByTimeAsync(0); });
    await act(async () => { screen.getAllByText('refresh')[1].click(); await vi.advanceTimersByTimeAsync(0); });
    onServer = null;
    await act(async () => { answered({ error: null }); await vi.advanceTimersByTimeAsync(0); });
    await hear(null);
    expect(screen.getAllByText('nobody')).toHaveLength(2);
    expect(screen.queryByText('ended')).toBeNull();
  });

  it('a sign-out that failed leaves no mark', async () => {
    const failing = provider('ann');
    failing.signOut = vi.fn(async () => ({ error: new Error('down') }));
    render(<AuthContextProvider provider={failing}><Shown /></AuthContextProvider>);
    await act(async () => { await Promise.resolve(); });
    await act(async () => { screen.getByText('out').click(); await vi.advanceTimersByTimeAsync(0); });
    expect(screen.getByText('ann')).toBeTruthy();
    onServer = null;
    await hear(null);
    expect(screen.getByText('ended')).toBeTruthy();
  });

  it('asks nothing when the other tab shows the same person, and changes nothing without an answer', async () => {
    await tab('ann');
    await hear('ann');
    expect(asked).not.toHaveBeenCalled();
    onServer = undefined;
    await hear(null);
    expect(asked).toHaveBeenCalledTimes(1);
    expect(screen.getByText('ann')).toBeTruthy();
    onServer = 'ann';
    await hear('bob');
    expect(screen.getByText('ann')).toBeTruthy();
    expect(reload).not.toHaveBeenCalled();
  });

  it('asks when the tab comes back to the front, not on every focus', async () => {
    await tab('ann');
    onServer = 'bob';
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    expect(asked).not.toHaveBeenCalled();
    vi.setSystemTime(Date.now() + 31_000);
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('leaves a tab that shows nobody alone, and the apps', async () => {
    await tab(null);
    onServer = 'bob';
    await hear('bob');
    expect(asked).not.toHaveBeenCalled();
    cleanup();
    FakeChannel.said = [];
    native.is = true;
    await tab('ann');
    expect(FakeChannel.all).toHaveLength(0);
    expect(FakeChannel.said).toEqual([]);
  });
});
