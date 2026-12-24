/**
 * The Live Desk and a call in progress a colleague handed over
 * (GET /api/call-center/queue `handed_over`, and the rows of `queue` with
 * `accepted_at`): it is on the desk, it is answered like a new call, only one
 * handed to this operator by name is declined, and its clock runs from the
 * hand-over.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';

type Dict = Record<string, unknown>;
const state = vi.hoisted(() => ({
  queue: [] as Record<string, unknown>[],
  handedOver: undefined as Record<string, unknown>[] | undefined,
  accept: null as unknown as ReturnType<typeof vi.fn>,
  reject: null as unknown as ReturnType<typeof vi.fn>,
  capabilities: undefined as Record<string, unknown> | undefined,
}));

vi.mock('@/hooks/useWorkspace', () => ({ useActiveWorkspace: () => ({ workspace: { id: 'ws-1' }, notFound: false }) }));
vi.mock('@/lib/call-center-api', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/call-center-api')>();
  return { ...real, callCenterApi: { ...real.callCenterApi, acceptCall: (...a: unknown[]) => state.accept(...a), rejectCall: (...a: unknown[]) => state.reject(...a) } };
});
const rows = () => [...state.queue, ...(state.handedOver ?? [])];
vi.mock('@/hooks/useCallCenter', () => ({
  useCallCenterCalls: () => ({ data: { calls: [] } }),
  useCallCenterCall: (_ws: string, id: string | null) => {
    const call = rows().find((r) => r.call_session_id === id)?.call_session;
    return { data: call ? { call, events: [], rating: null } : undefined };
  },
  useCallCenterQueue: () => ({ data: { queue: state.queue, handed_over: state.handedOver }, isLoading: false }),
  useCallCenterOverview: () => ({ data: undefined }),
  useCallCenterCapabilities: () => ({ data: state.capabilities }),
  useCallCenterSettings: () => ({ data: undefined }),
}));
vi.mock('@/hooks/useVisitorNetwork', () => ({ useVisitorNetworkBatchBySession: () => ({ data: undefined, isPending: false }) }));
vi.mock('@/hooks/useGeoEnrichmentRealtime', () => ({ useGeoEnrichmentRealtime: () => undefined }));
vi.mock('@/features/visitors/VisitorNetworkCard', () => ({ VisitorNetworkCard: () => null, VisitorNetworkInline: () => null }));
vi.mock('@/hooks/use-toast', () => ({ toast: vi.fn() }));
vi.mock('@/components/call-center/OperatorMediaConsole', () => ({ default: () => <div data-testid="console" /> }));
vi.mock('@/features/calls/TransferCallDialog', () => ({ TransferCallDialog: () => null }));
vi.mock('@/features/calls/CallNotesPanel', () => ({ CallNotesPanel: () => null }));
vi.mock('@/features/calls/OperatorRecordingControls', () => ({
  useOperatorRecording: () => ({}),
  RecordingStatusStrip: () => null,
  RecordingToolbarButton: () => null,
}));

const { DeskCallProvider } = await import('@/features/calls/DeskCallContext');
const LiveQueuePage = (await import('@/pages/app/call-center/LiveQueuePage')).default;

const ago = (seconds: number) => new Date(Date.now() - seconds * 1000).toISOString();
function entry(id: string, name: string, callState: string, extra: Dict = {}): Dict {
  return {
    id: `q-${id}`, call_session_id: id, state: 'queued', channel: 'audio', priority: 0, created_at: ago(600), ...extra,
    call_session: {
      id, workspace_id: 'ws-1', state: callState, call_type: 'audio', visitor_name: name, visitor_email: null, visitor_phone: null,
      subject: null, page_url: null, page_title: null, origin: null, created_at: ago(600), ended_at: null, duration_seconds: null,
      end_reason: null, provider: 'livekit', provider_room_id: null, entry_source: 'call_widget', metadata: {},
    },
  };
}
function mount() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <I18nProvider initialLocale="en" initialTranslations={en}><DeskCallProvider><LiveQueuePage /></DeskCallProvider></I18nProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
// `hidden`: every button counts, and the query skips the slow visibility walk.
const answers = () => screen.queryAllByRole('button', { name: en.callCenter.desk.answer, hidden: true });
const declines = () => screen.queryAllByRole('button', { name: en.callCenter.desk.decline, hidden: true });

beforeEach(() => {
  state.queue = [];
  state.handedOver = [];
  state.capabilities = undefined;
  state.reject = vi.fn(async () => ({ ok: true }));
  state.accept = vi.fn(async () => ({ ok: true, token: 'tok', connect: { supported: true, provider: 'livekit' } }));
});
afterEach(() => { cleanup(); sessionStorage.clear(); });

describe('a call in progress handed over', { timeout: 30_000 }, () => {
  it('to this operator by name: answered or declined from the desk, never ended from outside', async () => {
    state.handedOver = [entry('c1', 'Sara Ahmadi', 'active', { state: 'offered', accepted_at: ago(500), last_routing_at: ago(5) })];
    mount();
    await screen.findAllByText('Sara Ahmadi');
    expect(screen.getByText(en.callCenter.events.call_transferred)).toBeTruthy();
    // The row and the call's own header.
    await waitFor(() => expect(answers()).toHaveLength(2));
    expect(declines()).toHaveLength(2);
    expect(screen.queryByRole('button', { name: en.callCenter.queue.end, hidden: true })).toBeNull();
    // Its clock runs from the hand-over, not from the visitor's call.
    expect(screen.getAllByText(/^0:[0-5]\d$/).length).toBeGreaterThan(0);
    expect(screen.queryByText(/^1\d:\d\d$/)).toBeNull();

    fireEvent.click(answers()[0]);
    await screen.findByTestId('console');
    expect(state.accept).toHaveBeenCalledWith('ws-1', 'c1', false); // an answer, not a way back
  });

  it('refused: off this operator\'s desk at once and while it is everyone\'s, until it is handed over again', async () => {
    const offer = ago(5);
    const everyones = ago(0);
    state.reject = vi.fn(async () => ({ ok: true, offered_since: everyones }));
    // Whatever their role: it is theirs to refuse, and goes to the others.
    state.capabilities = { viewer_may_operate: true, viewer_may_decline_for_all: false };
    state.handedOver = [entry('c1', 'Sara Ahmadi', 'active', { state: 'offered', accepted_at: ago(500), last_routing_at: offer })];
    mount();
    await screen.findAllByText('Sara Ahmadi');
    fireEvent.click(declines()[0]);
    await waitFor(() => expect(screen.queryByText('Sara Ahmadi')).toBeNull());
    expect(state.reject).toHaveBeenCalledWith('ws-1', 'c1');
    cleanup();
    // The others' offer, as the database writes the same moment.
    state.queue = [entry('c1', 'Sara Ahmadi', 'active', { accepted_at: ago(500), last_routing_at: everyones.replace('Z', '+00:00') }), entry('c2', 'Reza Karimi', 'pending')];
    state.handedOver = [];
    mount();
    await screen.findAllByText('Reza Karimi');
    expect(screen.queryByText('Sara Ahmadi')).toBeNull();
    expect(screen.getByRole('button', { name: en.callCenter.desk.showPutAway.replace('{{n}}', '1') })).toBeTruthy();
    cleanup();
    state.queue = [];
    state.handedOver = [entry('c1', 'Sara Ahmadi', 'active', { state: 'offered', accepted_at: ago(500), last_routing_at: new Date(Date.now() + 1000).toISOString() })];
    mount();
    expect((await screen.findAllByText('Sara Ahmadi')).length).toBeGreaterThan(0);
  });

  it('to the whole team, beside a new call: only the new call can be declined', async () => {
    state.queue = [
      entry('c1', 'Sara Ahmadi', 'active', { accepted_at: ago(500), last_routing_at: ago(5) }),
      entry('c2', 'Reza Karimi', 'pending'),
    ];
    mount();
    const row = (await screen.findAllByText('Reza Karimi'))[0].closest('.group') as HTMLElement;
    expect(within(row).getByRole('button', { name: en.callCenter.desk.decline })).toBeTruthy();
    expect(within(row).getByRole('button', { name: en.callCenter.desk.answer })).toBeTruthy();
    const handed = screen.getAllByText('Sara Ahmadi')[0].closest('.group') as HTMLElement;
    expect(within(handed).queryByRole('button', { name: en.callCenter.desk.decline })).toBeNull();
    expect(within(handed).getByRole('button', { name: en.callCenter.desk.answer })).toBeTruthy();
  });

  it('a server that does not send it yet: the line as before', async () => {
    state.handedOver = undefined;
    state.queue = [entry('c2', 'Reza Karimi', 'pending')];
    mount();
    await screen.findAllByText('Reza Karimi');
    expect(answers().length).toBeGreaterThan(0);
    expect(declines().length).toBeGreaterThan(0);
  });
});
