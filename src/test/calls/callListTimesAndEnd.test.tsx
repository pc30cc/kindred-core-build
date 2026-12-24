/**
 * Call center lists that reach back further than today (the visitor's earlier
 * calls on the Live Desk, the Overview's missed calls) say the day with the
 * time; the waits on both pages grow while the queue itself stays as it is;
 * the Overview's answer rate and handle time are the server's;
 * and a live call the server refuses to end from the call log says so.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';
import { formatDateTime, formatTime } from '@/lib/date';

const h = vi.hoisted(() => ({
  calls: [] as Record<string, unknown>[],
  live: null as Record<string, unknown> | null,
  end: vi.fn(),
  toast: vi.fn(),
  invalidated: 0,
  queue: null as unknown,
  overview: undefined as unknown,
  settings: undefined as unknown,
}));
vi.mock('@/hooks/useWorkspace', () => ({ useActiveWorkspace: () => ({ workspace: { id: 'ws-1' }, notFound: false }) }));
vi.mock('@/hooks/useWorkspaceRole', async (original) => ({ ...(await original<object>()), useWorkspaceRole: () => ({ data: 'agent' }) }));
vi.mock('@/hooks/useCallCenter', () => ({
  useCallCenterCalls: () => ({ data: { calls: h.calls } }),
  useCallCenterCallLog: () => ({ data: {}, calls: h.live ? [h.live] : [], hasNextPage: false }),
  useCallCenterCall: (_ws: string, id: string | null) => ({ data: id && h.live ? { call: h.live, events: [], rating: null } : undefined }),
  useCallCenterQueue: () => h.queue ?? ({
    data: { queue: h.live ? [{ id: 'q1', call_session_id: h.live.id, state: 'queued', channel: 'voice', priority: 100, created_at: h.live.created_at, call_session: h.live }] : [] },
    isLoading: false,
  }),
  useCallCenterOverview: () => ({ data: h.overview }),
  useCallCenterSettings: () => ({ data: h.settings }),
  useCallCenterCallbacks: () => ({ data: undefined }),
  useCallCenterAgentPresence: () => ({ data: { presence: [{ user_id: 'bob', full_name: 'Bob Green', email: null, status: 'busy', active_call_count: 1 }] } }),
  useCallCenterCapabilities: () => ({ data: undefined }),
  useUpdateCallCenterSettings: () => ({ isPending: false }),
}));
vi.mock('@/lib/call-center-api', async (original) => ({
  ...(await original<typeof import('@/lib/call-center-api')>()),
  callCenterApi: { endCall: h.end, listCallRecordings: async () => ({ recordings: [] }) },
}));
vi.mock('@/hooks/useEntitlements', () => ({ usePlanAccess: () => ({ status: 'ready', module: () => true, feature: () => true, channel: () => true, limit: () => null }) }));
vi.mock('@/hooks/useVisitorNetwork', () => ({ useVisitorNetworkBatchBySession: () => ({ data: undefined, isPending: false }) }));
vi.mock('@/hooks/useGeoEnrichmentRealtime', () => ({ useGeoEnrichmentRealtime: () => undefined }));
vi.mock('@/features/visitors/VisitorNetworkCard', () => ({ VisitorNetworkCard: () => null, VisitorNetworkInline: () => null }));
vi.mock('@/hooks/use-toast', () => ({ toast: h.toast }));
vi.mock('@/components/call-center/OperatorMediaConsole', () => ({ default: () => null }));
vi.mock('@/features/calls/TransferCallDialog', () => ({ TransferCallDialog: () => null }));
vi.mock('@/features/calls/CallNotesPanel', () => ({ CallNotesPanel: () => null }));
vi.mock('@/features/calls/OperatorRecordingControls', () => ({
  useOperatorRecording: () => ({}), RecordingStatusStrip: () => null, RecordingToolbarButton: () => null,
}));

const CallsPage = (await import('@/pages/app/call-center/CallsPage')).default;
const LiveQueuePage = (await import('@/pages/app/call-center/LiveQueuePage')).default;
const OverviewPage = (await import('@/pages/app/call-center/OverviewPage')).default;

configure({ asyncUtilTimeout: 10_000 });
vi.setConfig({ testTimeout: 40_000, hookTimeout: 40_000 });

const row = (id: string, state: string, created_at: string) => ({
  id, workspace_id: 'ws-1', state, call_type: 'audio', visitor_name: 'Sara Ahmadi', visitor_email: 'sara@example.com', visitor_phone: null,
  visitor_session_id: null, created_at, duration_seconds: null, metadata: {}, entry_source: 'call_widget',
});
const TODAY = new Date().toISOString();
const LAST_WEEK = new Date(Date.now() - 7 * 86_400_000).toISOString();

let qc: QueryClient;
function mount(page: ReactNode) {
  qc = new QueryClient();
  h.invalidated = 0;
  vi.spyOn(qc, 'invalidateQueries').mockImplementation(async () => { h.invalidated++; });
  render(
    <QueryClientProvider client={qc}>
      <MemoryRouter><I18nProvider initialLocale="en" initialTranslations={en}>{page}</I18nProvider></MemoryRouter>
    </QueryClientProvider>,
  );
}
beforeEach(() => { h.calls = []; h.live = null; h.queue = null; h.overview = undefined; h.settings = undefined; h.end.mockReset(); h.toast.mockReset(); });
afterEach(cleanup);

describe('when an earlier call was', () => {
  it('the Overview\'s missed calls: the day of an older one, the time of today\'s', () => {
    h.calls = [row('c1', 'missed', TODAY), row('c2', 'missed', LAST_WEEK)];
    mount(<OverviewPage />);
    expect(screen.getByText(formatTime(TODAY))).toBeTruthy();
    expect(screen.getByText(formatDateTime(LAST_WEEK))).toBeTruthy();
  });

  it('the visitor\'s earlier calls on the Live Desk', async () => {
    h.live = row('c0', 'queued', TODAY);
    h.calls = [row('c2', 'ended', LAST_WEEK)];
    mount(<LiveQueuePage />);
    expect(await screen.findByText(formatDateTime(LAST_WEEK))).toBeTruthy();
  });
});

describe('a caller waiting alone', () => {
  afterEach(() => { vi.useRealTimers(); });
  /** The queue as React Query keeps it: the same rows, the same array, until one changes. */
  const QUEUE = { data: { queue: [] as unknown[] }, isLoading: false };

  it.each([
    ['Live Desk', () => <LiveQueuePage />, en.callCenter.queue.chips.slaBreached],
    ['Overview', () => <OverviewPage />, en.callCenter.overview.metrics.slaBreached],
  ] as const)('%s: is counted once they have waited too long', async (_what, page, label) => {
    vi.useFakeTimers();
    h.live = row('c0', 'queued', new Date(Date.now() - 20_000).toISOString());
    QUEUE.data.queue = [{ id: 'q1', call_session_id: 'c0', state: 'queued', channel: 'voice', priority: 100, created_at: h.live.created_at, call_session: h.live }];
    h.queue = QUEUE;
    mount(page());
    const counted = () => screen.getByText(label).nextElementSibling!.textContent;
    expect(counted()).toBe('0');
    await act(async () => { await vi.advanceTimersByTimeAsync(200_000); });
    expect(counted()).toBe('1');
  });
});

describe('the Overview\'s answer rate and handle time', () => {
  const figure = (label: string) => screen.getByText(label).nextElementSibling!.textContent;
  const { answerRate, avgHandleTime } = en.callCenter.overview.metrics;

  it('are the server\'s, over all of today\'s calls, whatever the loaded list holds', () => {
    h.calls = [row('c1', 'ended', LAST_WEEK), row('c2', 'missed', TODAY)];
    h.overview = { today_calls: 5, answered_today: 4, answer_rate: 80, avg_handle_seconds: 240 };
    mount(<OverviewPage />);
    expect(figure(answerRate)).toBe('80%');
    expect(figure(avgHandleTime)).toMatch(/4/);
  });

  it('with nothing to count: no figure', () => {
    h.overview = { today_calls: 0, answered_today: 0, answer_rate: null, avg_handle_seconds: null };
    mount(<OverviewPage />);
    expect(figure(answerRate)).toBe('—');
    expect(figure(avgHandleTime)).toBe('—');
  });
});

describe('the Overview\'s status', () => {
  const { operationsLive, minutesUsedUp, minutesUsedUpHint } = en.callCenter.overview;
  it('names the month\'s call minutes once they are used up', () => {
    h.settings = { platform: { call_center_enabled: true }, settings: { enabled: true } };
    h.overview = { provider: { ready: true }, minutes_used_up: null };
    mount(<OverviewPage />);
    expect(screen.getByText(operationsLive)).toBeTruthy();
    cleanup();
    h.overview = { provider: { ready: true }, minutes_used_up: { limit: 1500 } };
    mount(<OverviewPage />);
    expect(screen.queryByText(operationsLive)).toBeNull();
    expect(screen.getByText(minutesUsedUp)).toBeTruthy();
    expect(screen.getByText(minutesUsedUpHint.replace('{{limit}}', '1,500'))).toBeTruthy();
  });
});

describe('ending a live call from the call log', () => {
  async function press() {
    h.live = row('c0', 'active', TODAY);
    mount(<CallsPage />);
    fireEvent.click(screen.getByText('Sara Ahmadi'));
    fireEvent.click(await screen.findByRole('button', { name: en.callCenter.calls.endCall }));
    await waitFor(() => expect(h.invalidated).toBe(1));
  }

  it('refused: says so, and reads the list again', async () => {
    h.end.mockRejectedValue(Object.assign(new Error('Another operator has this call'), { code: 'call_assigned_to_another_operator' }));
    await press();
    expect(h.toast).toHaveBeenCalledWith(expect.objectContaining({
      title: en.callCenter.desk.endFailed, description: en.callCenter.callErrors.call_assigned_to_another_operator, variant: 'destructive',
    }));
  });

  it('a colleague is in it: asks first, by their name', async () => {
    h.end.mockResolvedValue({ ok: true });
    h.live = { ...row('c0', 'active', TODAY), assigned_agent_id: 'bob' };
    mount(<CallsPage />);
    fireEvent.click(screen.getByText('Sara Ahmadi'));
    const press = async () => {
      fireEvent.click(await screen.findByRole('button', { name: en.callCenter.calls.endCall }));
      const question = await screen.findByRole('alertdialog');
      expect(question.textContent).toContain('Bob Green');
      return question;
    };
    fireEvent.click(within(await press()).getByRole('button', { name: en.callCenter.common.cancel }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(h.end).not.toHaveBeenCalled();
    fireEvent.click(within(await press()).getByRole('button', { name: en.callCenter.calls.endCall }));
    await waitFor(() => expect(h.end).toHaveBeenCalledWith('ws-1', 'c0'));
  });

  it('over already: the list is read again, with no error', async () => {
    h.end.mockRejectedValue(Object.assign(new Error('call_not_active'), { code: 'call_not_active' }));
    await press();
    expect(h.toast).not.toHaveBeenCalled();
  });
});
