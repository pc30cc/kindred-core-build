/**
 * A call the operator is still in after a reload is offered on every page of
 * the panel (ReturnToDeskCall, drawn by DeskCallProvider): once, only while
 * the server says it is on and theirs, never where the call is open already,
 * in this tab or another one, and not twice on its own Live Desk.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, useNavigate } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';

const h = vi.hoisted(() => ({
  call: {} as Record<string, unknown>,
  events: [] as Record<string, unknown>[],
  get: null as unknown as ReturnType<typeof vi.fn>,
  accept: null as unknown as ReturnType<typeof vi.fn>,
  held: [] as { name: string }[],
  toast: vi.fn(),
}));
vi.mock('@/features/auth/AuthContext', () => ({ useAuth: () => ({ user: { id: 'me' } }) }));
vi.mock('@/hooks/use-toast', () => ({ toast: h.toast }));
vi.mock('@/lib/call-center-api', () => ({ callCenterApi: {
  getCall: (...a: unknown[]) => h.get(...a),
  acceptCall: (...a: unknown[]) => h.accept(...a),
} }));
vi.mock('@/features/calls/DeskCallConsole', () => ({
  DeskCallConsole: ({ call, onOver }: { call: { callId: string }; onOver: (goesOn: boolean) => void }) => (
    <div data-testid="console">{call.callId}<button onClick={() => onOver(false)}>over</button><button onClick={() => onOver(true)}>elsewhere</button></div>
  ),
}));
const { DeskCallProvider } = await import('@/features/calls/DeskCallContext');
await import('@/features/calls/ReturnToDeskCall');
const D = en.callCenter.desk;

let go: (to: string) => void;
function Nav() { go = useNavigate(); return null; }
const settle = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
async function open(at = '/acme/contacts') {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={[at]}>
        <I18nProvider initialLocale="en" initialTranslations={en}><DeskCallProvider><Nav /></DeskCallProvider></I18nProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  await settle();
  await settle();
}
const button = () => screen.queryByRole('button', { name: D.returnToCall });
const KEY = 'desk-call-open';
/** The page was closed during call a. */
const wasIn = () => localStorage.setItem(KEY, JSON.stringify({ workspaceId: 'ws-acme', slug: 'acme', callId: 'a' }));

beforeEach(() => {
  vi.useFakeTimers();
  h.call = { id: 'a', state: 'active', assigned_agent_id: 'me', call_type: 'video', visitor_name: 'Sara Ahmadi' };
  h.get = vi.fn(async () => ({ call: h.call, events: h.events }));
  h.events = [];
  h.accept = vi.fn(async () => ({ token: 'tok', connect: { supported: true } }));
  h.held = [];
  vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { locks: {
    query: async () => ({ held: h.held }),
    request: async (name: string, _o: unknown, fn: () => Promise<void>) => {
      const lock = { name };
      h.held.push(lock);
      await fn();
      h.held = h.held.filter((l) => l !== lock);
    },
  } }));
});
afterEach(() => { cleanup(); localStorage.clear(); vi.unstubAllGlobals(); vi.useRealTimers(); h.toast.mockClear(); });

describe('the way back to a call that is still on', () => {
  it('any page offers it, and one click is back in it', async () => {
    wasIn();
    await open();
    expect(screen.getByText('Sara Ahmadi')).toBeTruthy();
    expect(document.querySelectorAll('[data-return-to-call][data-call-surface]').length).toBe(1);
    await act(async () => { fireEvent.click(button()!); });
    await settle();
    expect(h.accept.mock.calls).toEqual([['ws-acme', 'a', true]]);
    expect(screen.getByTestId('console').textContent).toContain('a');
    expect(button()).toBeNull();
    // Open here now; once it is over nothing is offered any more.
    expect(h.held.map((l) => l.name)).toEqual(['desk-call:a']);
    expect(localStorage.getItem(KEY)).not.toBeNull();
    await act(async () => { fireEvent.click(screen.getByText('over')); });
    expect(localStorage.getItem(KEY)).toBeNull();
    expect(h.held).toEqual([]);
  });

  it('a page that was in no call asks nothing', async () => {
    await open();
    await settle(20_000);
    expect(h.get).not.toHaveBeenCalled();
    expect(button()).toBeNull();
  });

  it.each([
    ['is over', { state: 'ended' }], ['is a colleague\'s now', { assigned_agent_id: 'other' }],
  ])('a call that %s is not offered, nor asked about again', async (_what, now) => {
    wasIn();
    Object.assign(h.call, now);
    await open();
    await settle(20_000);
    expect(button()).toBeNull();
    expect(h.get).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it('handed over and still waiting for a colleague: offered until one takes it', async () => {
    wasIn();
    Object.assign(h.call, { assigned_agent_id: 'bob', transfer_from_agent_id: 'me' });
    h.events = [{ event_type: 'call_accepted', actor_id: 'me' }, { event_type: 'call_transferred', actor_id: 'me' }];
    await open();
    expect(button()).not.toBeNull();
    h.events = [...h.events, { event_type: 'call_accepted', actor_id: 'bob' }];
    await settle(5_000);
    expect(button()).toBeNull();
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it('open in another tab: not offered until that tab lets it go', async () => {
    wasIn();
    h.held = [{ name: 'desk-call:a' }];
    await open();
    expect(button()).toBeNull();
    expect(h.get).not.toHaveBeenCalled();
    h.held = [];
    await settle(5_000);
    expect(button()).not.toBeNull();
  });

  it('its own Live Desk leads back itself; another workspace\'s does not', async () => {
    wasIn();
    await open('/acme/call-center/queue');
    expect(button()).toBeNull();
    act(() => go('/other/call-center/queue'));
    expect(button()).not.toBeNull();
  });

  it('put away, it stays away', async () => {
    wasIn();
    await open();
    fireEvent.click(screen.getByRole('button', { name: en.inbox['callSurface.close'] }));
    await settle(20_000);
    expect(button()).toBeNull();
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it('a colleague took it meanwhile: said in words, and gone', async () => {
    wasIn();
    h.accept = vi.fn(async () => { throw Object.assign(new Error('call_already_accepted'), { code: 'call_already_accepted' }); });
    await open();
    await act(async () => { fireEvent.click(button()!); });
    await settle();
    expect(h.toast.mock.calls[0][0].description).toBe(en.callCenter.callErrors.call_already_accepted);
    expect(button()).toBeNull();
  });
});
