/**
 * The call center's pages when a read fails: they say so and offer Retry, a
 * number nobody could read is a dash, and "no calls waiting", "no callbacks",
 * "off in this workspace" or a zero wait for an answer. On the Live Desk the
 * calls already shown stay, and the page says that it is not live.
 *
 * @vitest-environment jsdom
 */
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';
import fa from '@/i18n/locales/fa';
import tr from '@/i18n/locales/tr';
import { pollState } from '@/lib/queryRetry';

const srv = vi.hoisted(() => ({ down: null as RegExp | null, queue: [] as unknown[] }));
vi.mock('@/hooks/useWorkspace', () => ({ useActiveWorkspace: () => ({ workspace: { id: 'ws-1' }, notFound: false }) }));
vi.mock('@/features/auth/AuthContext', () => ({ useAuth: () => ({ user: { id: 'me' } }) }));
vi.mock('@/hooks/useWorkspaceRole', () => ({ useWorkspaceRole: () => 'owner', isWorkspaceAdmin: () => true }));
vi.mock('@/hooks/useVisitorNetwork', () => ({ useVisitorNetworkBatchBySession: () => ({ data: undefined, isPending: false }) }));
vi.mock('@/hooks/useGeoEnrichmentRealtime', () => ({ useGeoEnrichmentRealtime: () => undefined }));
vi.mock('@/features/visitors/VisitorNetworkCard', () => ({ VisitorNetworkCard: () => null, VisitorNetworkInline: () => null }));
vi.mock('@/features/calls/useCallCenterMasterSwitch', () => ({
  useCallCenterMasterSwitch: () => ({ enabled: true, canToggle: false, toggle: vi.fn(), isPending: false }),
}));
vi.mock('@/hooks/use-toast', () => ({ toast: vi.fn() }));

const { DeskCallProvider } = await import('@/features/calls/DeskCallContext');
const pages = {
  desk: (await import('@/pages/app/call-center/LiveQueuePage')).default,
  callbacks: (await import('@/pages/app/call-center/CallbacksPage')).default,
  calls: (await import('@/pages/app/call-center/CallsPage')).default,
  recordings: (await import('@/pages/app/call-center/RecordingsPage')).default,
  overview: (await import('@/pages/app/call-center/OverviewPage')).default,
  settings: (await import('@/pages/app/call-center/SettingsPage')).default,
};
const { TransferCallDialog } = await import('@/features/calls/TransferCallDialog');
const { CallNotesPanel } = await import('@/features/calls/CallNotesPanel');

const C = en.callCenter;
const answers: Array<[RegExp, () => unknown]> = [
  [/\/calls\/c1\?/, () => ({ call: waiting().call_session, events: [], rating: null })],
  [/\/queue\?/, () => ({ queue: srv.queue, handed_over: [] })],
  [/\/overview\?/, () => ({ waiting_calls: 0, active_calls: 0, missed_today: 0, today_calls: 0, callbacks_pending: 0, provider: { ready: true }, recording: null })],
  [/\/settings\?/, () => ({ settings: { enabled: true, callback_enabled: true, workspace_id: 'ws-1' }, platform: { enabled: true, callback_enabled: true } })],
  [/\/capabilities\?/, () => ({ enabled: true, platform_enabled: true, workspace_enabled: true, recording: { enabled_by_platform: true, enabled_by_plan: true } })],
  [/\/callbacks\?/, () => ({ callbacks: [] })],
  [/\/recordings\?/, () => ({ recordings: [] })],
  [/\/notes\?/, () => ({ notes: [] })],
  [/\/calls\?/, () => ({ calls: [] })],
  [/presence\?/, () => ({ agents: [], presence: [] })],
  [/departments\?/, () => ({ departments: [] })],
];
let client: QueryClient;
function show(ui: ReactNode) {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <I18nProvider initialLocale="en" initialTranslations={en}><DeskCallProvider>{ui}</DeskCallProvider></I18nProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
const waiting = () => {
  const at = new Date(Date.now() - 600_000).toISOString();
  return {
    id: 'q-c1', call_session_id: 'c1', state: 'queued', channel: 'audio', priority: 0, created_at: at,
    call_session: { id: 'c1', workspace_id: 'ws-1', state: 'pending', call_type: 'audio', visitor_name: 'Sara Ahmadi', created_at: at, provider: 'livekit', entry_source: 'call_widget', metadata: {} },
  };
};
const retryAll = () => { for (const b of screen.getAllByRole('button', { name: en.common.retry, hidden: true })) fireEvent.click(b); };

beforeEach(() => {
  srv.down = null;
  srv.queue = [];
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (srv.down?.test(String(url))) return new Response('{"error":"unavailable"}', { status: 503 });
    const found = answers.find(([path]) => path.test(String(url)));
    return new Response(JSON.stringify(found ? found[1]() : {}), { status: 200 });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('a call center page that could not be read', { timeout: 60_000 }, () => {
  it.each([
    ['desk', /call-center/, C.queue.noCallsWaiting, en.common.loadFailed],
    ['callbacks', /call-center/, /^No .* callbacks\.$/, en.common.loadFailed],
    ['calls', /call-center/, C.calls.noMatches, C.calls.loadFailed],
    ['recordings', /capabilities/, C.recordingsPage.empty, en.common.loadFailed],
    ['recordings', /\/recordings\?/, C.recordingsPage.empty, C.recordingsPage.loadFailed],
    ['overview', /call-center/, C.overview.queueClear, en.common.loadFailed],
    ['overview', /callbacks/, C.overview.nothingPending, en.common.loadFailed],
  ] as const)('%s (%s): the failure and Retry, then the empty answer', async (name, down, empty, failed) => {
    const Page = pages[name];
    srv.down = down;
    show(<Page />);
    expect((await screen.findAllByText(failed)).length).toBeGreaterThan(0);
    expect(screen.queryByText(empty)).toBeNull();
    // With nothing read, no figure is a zero.
    if (down.test('call-center')) expect(screen.queryAllByText('0')).toHaveLength(0);
    srv.down = null;
    retryAll();
    expect((await screen.findAllByText(empty)).length).toBeGreaterThan(0);
  });

  it('the settings open no form on defaults', async () => {
    srv.down = /\/settings\?/;
    show(<pages.settings />);
    expect(await screen.findByText(en.common.loadFailed)).toBeTruthy();
    expect(screen.queryAllByRole('switch')).toHaveLength(0);
    expect(screen.queryAllByRole('textbox')).toHaveLength(0);
  });

  it('the notes and the transfer list say so too', async () => {
    srv.down = /call-center/;
    show(<><CallNotesPanel workspaceId="ws-1" callId="c1" /><TransferCallDialog enabled workspaceId="ws-1" callId="c1" /></>);
    expect(await screen.findByText(en.inbox.notesLoadFailed)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: C.transfer.button }));
    expect(await within(await screen.findByRole('dialog')).findByText(en.common.loadFailed)).toBeTruthy();
    expect(screen.queryByText(C.notes.empty)).toBeNull();
  });
});

describe('the Live Desk while its calls are shown', { timeout: 60_000 }, () => {
  it('a later failure leaves the calls and says "not live", until one read succeeds', async () => {
    srv.queue = [waiting()];
    show(<pages.desk />);
    expect((await screen.findAllByText('Sara Ahmadi')).length).toBeGreaterThan(0);
    expect(screen.getByText(C.queue.livePolling)).toBeTruthy();
    srv.down = /\/queue\?/;
    await act(async () => { await client.refetchQueries({ queryKey: ['call-center', 'queue'] }); });
    expect(await screen.findByText(C.queue.notLive)).toBeTruthy();
    expect(screen.getAllByText('Sara Ahmadi').length).toBeGreaterThan(0);
    expect(screen.queryByText(C.queue.livePolling)).toBeNull();
    srv.down = null;
    await act(async () => { await client.refetchQueries({ queryKey: ['call-center', 'queue'] }); });
    expect(await screen.findByText(C.queue.livePolling)).toBeTruthy();
    expect(screen.queryByText(C.queue.notLive)).toBeNull();
  });

  it('is said in the three languages', () => {
    for (const words of [fa, tr]) expect(words.callCenter.queue.notLive).not.toBe(C.queue.notLive);
  });
});

describe('a read tried again every few seconds', () => {
  const refetch = () => undefined;
  it('stays "failed" between two tries, while offline, and only until an answer', () => {
    expect(pollState({ data: undefined, isError: false, errorUpdateCount: 0, refetch }).isError).toBe(false);
    expect(pollState({ data: undefined, isError: false, errorUpdateCount: 2, refetch }).isError).toBe(true);
    expect(pollState({ data: undefined, isError: false, fetchStatus: 'paused', refetch }).isError).toBe(true);
    expect(pollState({ data: { queue: [] }, isError: false, errorUpdateCount: 2, fetchStatus: 'idle', refetch }).isError).toBe(false);
  });
});
