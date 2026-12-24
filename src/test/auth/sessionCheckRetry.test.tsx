/**
 * "Signed out" is the server's answer, never a session check that failed: a
 * page opened while the server restarts waits for the answer and stays where
 * it is (AuthContext, RequireAuth, RequireAdmin).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { AuthContextProvider, useAuth } from '@/features/auth/AuthContext';
import { RequireAuth } from '@/features/auth/RequireAuth';
import { RequireAdmin } from '@/features/admin/RequireAdmin';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';

vi.mock('@/hooks/useAdmin', () => ({ useIsGlobalAdmin: () => ({ data: true, isLoading: false }) }));

const USER = { user: { id: 'u1', email: 'op@test.local' } };
let answer: () => Promise<{ status: number; body: unknown }>;
let checks = 0;

function Where() {
  return <span data-testid="where">{useLocation().pathname}</span>;
}
function SignIn() {
  const { signIn, user, isLoading, refreshSession } = useAuth();
  return (
    <>
      <button onClick={() => void signIn({ email: 'op@test.local', password: 'x' })}>{user && !isLoading ? 'signed in' : 'sign in'}</button>
      <button onClick={() => void refreshSession()}>refresh</button>
    </>
  );
}

const mount = (path = '/ws_1/inbox') => render(
  <I18nProvider initialLocale="en" initialTranslations={en}>
    <MemoryRouter initialEntries={[path]}>
      <AuthContextProvider>
        <Where />
        <Routes>
          <Route path="/auth/login" element={<SignIn />} />
          <Route path="/admin" element={<RequireAdmin><p>the admin page</p></RequireAdmin>} />
          <Route path="*" element={<RequireAuth><p>the inbox</p></RequireAuth>} />
        </Routes>
      </AuthContextProvider>
    </MemoryRouter>
  </I18nProvider>,
);
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const where = () => screen.getByTestId('where').textContent;

beforeEach(() => {
  vi.useFakeTimers();
  checks = 0;
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (String(url).includes('/api/auth/login')) return new Response(JSON.stringify(USER), { status: 200 });
    if (!String(url).includes('/api/auth/session')) return new Response('{}', { status: 200 });
    checks += 1;
    const { status, body } = await answer();
    return new Response(JSON.stringify(body), { status });
  }));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('a session check that fails', () => {
  it.each([
    ['503', async () => ({ status: 503, body: { error: 'x' } })],
    ['429', async () => ({ status: 429, body: { error: 'x' } })],
    ['no network', async () => { throw new TypeError('Failed to fetch'); }],
  ])('%s: the page waits, asks again and opens where it was', async (_name, failure) => {
    answer = failure;
    mount();
    await wait(0);
    expect(where()).toBe('/ws_1/inbox');
    expect(screen.queryByText('the inbox')).toBeNull();
    expect(checks).toBe(1);

    answer = async () => ({ status: 200, body: USER });
    await wait(1_000);
    expect(checks).toBe(2);
    expect(screen.getByText('the inbox')).toBeTruthy();
    expect(where()).toBe('/ws_1/inbox');
  });

  it.each([['/ws_1/inbox', 'the inbox'], ['/admin', 'the admin page']])('%s says so after a few, keeps asking, and "Retry" asks at once', async (path, page) => {
    answer = async () => ({ status: 503, body: {} });
    mount(path);
    await wait(6_000);
    expect(screen.queryByRole('alert')).toBeNull();
    await wait(1_000);
    expect(screen.getByRole('alert').textContent).toContain(en.common.serverUnreachable);
    const before = checks;
    await wait(60_000);
    expect(checks).toBeGreaterThanOrEqual(before + 4);
    expect(where()).toBe(path);

    answer = async () => ({ status: 200, body: USER });
    fireEvent.click(screen.getByText(en.common.retry));
    await wait(0);
    expect(screen.getByText(page)).toBeTruthy();
    const settled = checks;
    await wait(60_000);
    expect(checks).toBe(settled);
  });

  it('nobody signed in is the login page, at once', async () => {
    answer = async () => ({ status: 200, body: { user: null } });
    mount();
    await wait(0);
    expect(where()).toBe('/auth/login');
    expect(checks).toBe(1);
  });

  it('someone who signs in meanwhile is not signed out by an older check', async () => {
    let late: (v: { status: number; body: unknown }) => void = () => {};
    answer = () => new Promise((resolve) => { late = resolve; });
    mount('/auth/login');
    fireEvent.click(screen.getByText('sign in'));
    await wait(0);
    expect(screen.getByText('signed in')).toBeTruthy();
    late({ status: 200, body: { user: null } });
    await wait(0);
    expect(screen.getByText('signed in')).toBeTruthy();
  });

  it('a refresh that fails is asked again too, and who was signed in before it no longer counts', async () => {
    answer = async () => ({ status: 200, body: USER });
    mount('/auth/login');
    await wait(0);
    expect(screen.getByText('signed in')).toBeTruthy();

    answer = async () => ({ status: 503, body: {} });
    fireEvent.click(screen.getByText('refresh'));
    await wait(0);
    expect(screen.getByText('sign in')).toBeTruthy();

    answer = async () => ({ status: 200, body: { user: null } });
    await wait(1_000);
    expect(checks).toBe(3);
    expect(screen.getByText('sign in')).toBeTruthy();
    await wait(60_000);
    expect(checks).toBe(3);
  });
});
