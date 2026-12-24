/**
 * The realtime connection belongs to the person signed in. The negotiated
 * token is kept for the whole tab session, and a change of person on one tab
 * loads no page: what was negotiated for the last person is dropped with the
 * rest of their cache, and the next one is asked for anew.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const auth = vi.hoisted(() => ({ user: null as { id: string } | null }));
vi.mock('@/features/auth/AuthContext', () => ({ useAuth: () => ({ user: auth.user, isLoading: false }) }));

const { IdentityCacheBoundary } = await import('@/features/auth/IdentityCacheBoundary');
const { resolveClientRealtimeProvider } = await import('@/realtime');
const { __resetClientRealtimeCache } = await import('@/realtime/resolveClientRealtimeProvider');

const WS = '11111111-1111-4111-8111-111111111111';
/** Whose session each negotiation was answered for. */
let negotiatedFor: Array<string | undefined>;

beforeEach(() => {
  negotiatedFor = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const connect = String(url).endsWith('/operator-connect');
    if (connect) negotiatedFor.push(auth.user?.id);
    return {
      ok: true, status: 200,
      json: async () => (connect
        ? { vendor: 'centrifugo', ws_url: 'wss://node.invalid/c', token: `token-${auth.user?.id}`, expires_at: Date.now() + 30 * 60_000 }
        : { overrides: [] }),
    };
  }));
});
afterEach(() => { cleanup(); __resetClientRealtimeCache(); vi.unstubAllGlobals(); });

it('the next person on the tab gets a connection of their own', async () => {
  const client = new QueryClient();
  const screenOf = () => (
    <QueryClientProvider client={client}><IdentityCacheBoundary><p>panel</p></IdentityCacheBoundary></QueryClientProvider>
  );
  auth.user = { id: 'ann' };
  const view = render(screenOf());
  const show = (user: typeof auth.user) => act(async () => { auth.user = user; view.rerender(screenOf()); });

  const hers = await resolveClientRealtimeProvider(WS);
  await show({ id: 'ann' });
  expect(await resolveClientRealtimeProvider(WS)).toBe(hers);

  await show(null);
  await show({ id: 'bob' });
  expect(await resolveClientRealtimeProvider(WS)).not.toBe(hers);
  expect(negotiatedFor).toEqual(['ann', 'bob']);
});
