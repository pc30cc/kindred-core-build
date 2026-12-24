/**
 * The Live Desk's calls for whom they are: a role that answers no calls has
 * no buttons for them, a Decline that is only this operator's takes the call
 * off this desk and leaves it ringing for the others, a refusal is said in
 * words, and on a phone the calls come before the numbers.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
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
  caps: undefined as Record<string, unknown> | undefined,
  overview: undefined as Record<string, unknown> | undefined,
  toast: vi.fn(),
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
  useCallCenterOverview: () => ({ data: state.overview }),
  useCallCenterCapabilities: () => ({ data: state.caps }),
  useCallCenterSettings: () => ({ data: undefined }),
}));
vi.mock('@/hooks/useVisitorNetwork', () => ({ useVisitorNetworkBatchBySession: () => ({ data: undefined, isPending: false }) }));
vi.mock('@/hooks/useGeoEnrichmentRealtime', () => ({ useGeoEnrichmentRealtime: () => undefined }));
vi.mock('@/features/visitors/VisitorNetworkCard', () => ({ VisitorNetworkCard: () => null, VisitorNetworkInline: () => null }));
vi.mock('@/hooks/use-toast', () => ({ toast: (...a: unknown[]) => state.toast(...a) }));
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
      id, workspace_id: 'ws-1', state: callState, call_type: 'audio', visitor_name: name, visitor_email: null, visitor_phone: '۰۹۱۲۳۴۵۶۷۸۹',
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
  state.caps = undefined;
  state.overview = undefined;
  state.toast = vi.fn();
  state.reject = vi.fn(async () => ({ ok: true }));
  state.handedOver = [];
  state.accept = vi.fn(async () => ({ ok: true, token: 'tok', connect: { supported: true, provider: 'livekit' } }));
});
afterEach(() => { cleanup(); sessionStorage.clear(); });

const D = en.callCenter.desk;
const refusal = (code: string) => vi.fn(async () => { throw Object.assign(new Error(code), { code, status: 409 }); });

describe('the desk by role', { timeout: 30_000 }, () => {
  beforeEach(() => { state.queue = [entry('c1', 'Sara Ahmadi', 'pending'), entry('c2', 'Reza Karimi', 'pending')]; });

  it('a role that answers no calls sees them, without buttons', async () => {
    state.caps = { viewer_may_operate: false, viewer_may_decline_for_all: false };
    mount();
    await screen.findAllByText('Sara Ahmadi');
    expect(answers()).toHaveLength(0);
    expect(declines()).toHaveLength(0);
    expect(screen.queryByRole('button', { name: en.callCenter.queue.acceptNow, hidden: true })).toBeNull();
    // Nor are they asked to accept: a colleague can.
    expect(screen.queryByText(en.callCenter.queue.mediaIdleHint)).toBeNull();
    expect(screen.getByText(en.callCenter.queue.colleagueAnswers)).toBeTruthy();
  });

  it('an operator\'s Decline: off this desk only, said so, and it can be shown again', async () => {
    state.caps = { viewer_may_operate: true, viewer_may_decline_for_all: false };
    mount();
    await screen.findAllByText('Sara Ahmadi');
    fireEvent.click(declines()[0]);
    await waitFor(() => expect(screen.queryByText('Sara Ahmadi')).toBeNull());
    expect(state.reject).not.toHaveBeenCalled();
    expect(state.toast).toHaveBeenCalledWith({ title: D.putAway, description: D.putAwayHint });
    expect(screen.getAllByText('Reza Karimi').length).toBeGreaterThan(0);
    // Still so after a reload of the page.
    cleanup();
    mount();
    await screen.findAllByText('Reza Karimi');
    expect(screen.queryByText('Sara Ahmadi')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: D.showPutAway.replace('{{n}}', '1') }));
    expect(screen.getAllByText('Sara Ahmadi').length).toBeGreaterThan(0);
  });

  it('handed over to them later, a call they had declined is on the desk', async () => {
    state.caps = { viewer_may_operate: true, viewer_may_decline_for_all: false };
    mount();
    await screen.findAllByText('Sara Ahmadi');
    fireEvent.click(declines()[0]);
    cleanup();
    state.queue = [];
    state.handedOver = [entry('c1', 'Sara Ahmadi', 'active', { accepted_at: ago(5), last_routing_at: ago(1) })];
    mount();
    expect((await screen.findAllByText('Sara Ahmadi')).length).toBeGreaterThan(0);
  });

  it('an elevated role\'s Decline, and one of a backend that says nothing: the server\'s', async () => {
    for (const caps of [{ viewer_may_operate: true, viewer_may_decline_for_all: true }, undefined]) {
      state.caps = caps;
      state.reject = vi.fn(async () => ({ ok: true }));
      mount();
      await screen.findAllByText('Sara Ahmadi');
      await act(async () => { fireEvent.click(declines()[0]); });
      expect(state.reject.mock.calls).toEqual([['ws-1', 'c1']]);
      cleanup();
    }
  });

  it.each(['call_already_accepted', 'operator_permission_required', 'call_not_active'] as const)('a refused answer (%s) is said in words', async (code) => {
    state.accept = refusal(code);
    mount();
    await screen.findAllByText('Sara Ahmadi');
    fireEvent.click(answers()[0]);
    await waitFor(() => expect(state.toast).toHaveBeenCalledTimes(1));
    expect(state.toast.mock.calls[0][0]).toMatchObject({ title: D.acceptFailed, description: en.callCenter.callErrors[code] });
  });

  it('a refusal without words of its own never shows the server\'s code', async () => {
    state.accept = refusal('accept_failed');
    mount();
    await screen.findAllByText('Sara Ahmadi');
    fireEvent.click(answers()[0]);
    await waitFor(() => expect(state.toast).toHaveBeenCalledTimes(1));
    expect(state.toast.mock.calls[0][0].description).toBe(en.callCenter.callErrors.generic);
  });
});

describe('the desk on a phone', { timeout: 30_000 }, () => {
  const numbers = () => screen.getByText(en.callCenter.queue.liveDesk).closest('[data-page="call-center-live"] > *')!;

  it('the numbers follow the calls while one waits, and lead otherwise', async () => {
    mount();
    expect(numbers().className).not.toContain('max-md:order-last');
    cleanup();
    state.queue = [entry('c1', 'Sara Ahmadi', 'pending')];
    mount();
    await screen.findAllByText('Sara Ahmadi');
    expect(numbers().className).toContain('max-md:order-last');
    for (const button of [...answers(), ...declines()]) expect(button.className).toContain('max-md:h-11');
  });
});

describe('what the desk says of a call', { timeout: 30_000 }, () => {
  it('the recording chip names recording, and the phone is dialled in Latin digits', async () => {
    state.overview = { recording: { effective_enabled: false, reason: 'platform_disabled' } };
    state.queue = [entry('c1', 'Sara Ahmadi', 'pending')];
    mount();
    await screen.findAllByText('Sara Ahmadi');
    const chip = screen.getByText(`Call recording: ${en.callCenter.rec.reason.platform_disabled}`);
    // A whole sentence goes on in a second line instead of out of the card.
    expect(chip.className).toContain('whitespace-normal');
    expect(chip.className).not.toContain('whitespace-nowrap');
    expect(document.querySelector('a[href^="tel:"]')?.getAttribute('href')).toBe('tel:09123456789');
  });
});
