/**
 * The call an operator answered at the Live Desk goes on until it is over
 * (DeskCallContext): looking at another row, opening another page or another
 * workspace never takes them out of its room, another caller is not answered
 * meanwhile, and after a reload the desk leads back to it.
 *
 * @vitest-environment jsdom
 */
import { useEffect, useRef, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useNavigate, useParams } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';

type Dict = Record<string, unknown>;
interface ConsoleProps { callId: string; token: string; onEnd: () => Promise<void>; onEndedConfirmed: (goesOn?: boolean) => void; onElsewhere: () => void; onAttention: () => void; onReconnect: () => Promise<unknown>; externalEndedReason: string | null; statusSlot: ReactNode }
const h = vi.hoisted(() => ({
  queue: [] as Record<string, unknown>[],
  stillOn: [] as Record<string, unknown>[],
  calls: {} as Record<string, Record<string, unknown>>,
  events: [] as Record<string, unknown>[],
  accept: null as unknown as ReturnType<typeof vi.fn>,
  end: null as unknown as ReturnType<typeof vi.fn>,
  log: [] as string[],
  console: null as unknown,
  toast: vi.fn(),
}));

vi.mock('@/features/auth/AuthContext', () => ({ useAuth: () => ({ user: { id: 'me' } }) }));
vi.mock('@/hooks/useWorkspace', () => ({ useActiveWorkspace: () => {
  const { slug } = useParams();
  return { workspace: { id: `ws-${slug}` }, notFound: false };
} }));
vi.mock('@/lib/call-center-api', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/call-center-api')>();
  return { ...real, callCenterApi: {
    ...real.callCenterApi,
    acceptCall: (...a: unknown[]) => h.accept(...a),
    endCall: (...a: unknown[]) => h.end(...a),
  } };
});
vi.mock('@/hooks/useCallCenter', () => ({
  useCallCenterCalls: (_ws: string, filters?: { status?: string }) => ({
    data: { calls: Object.values(h.calls).filter((c) => !filters?.status || c.state === filters.status) },
  }),
  useCallCenterCall: (_ws: string, id: string | null) => ({ data: id && h.calls[id] ? { call: h.calls[id], events: h.events, rating: null } : undefined }),
  useCallCenterQueue: () => ({ data: { queue: h.queue, handed_over: [], still_on: h.stillOn }, isLoading: false }),
  useCallCenterOverview: () => ({ data: undefined }),
  useCallCenterCapabilities: () => ({ data: undefined }),
  useCallCenterSettings: () => ({ data: undefined }),
  useCallCenterAgentPresence: () => ({ data: { presence: [{ user_id: 'bob', full_name: 'Bob Green', email: 'bob@example.com' }] } }),
}));
vi.mock('@/hooks/useVisitorNetwork', () => ({ useVisitorNetworkBatchBySession: () => ({ data: undefined, isPending: false }) }));
vi.mock('@/hooks/useGeoEnrichmentRealtime', () => ({ useGeoEnrichmentRealtime: () => undefined }));
vi.mock('@/features/visitors/VisitorNetworkCard', () => ({ VisitorNetworkCard: () => null, VisitorNetworkInline: () => null }));
vi.mock('@/hooks/use-toast', () => ({ toast: h.toast }));
vi.mock('@/features/calls/TransferCallDialog', () => ({ TransferCallDialog: () => null }));
vi.mock('@/features/calls/CallNotesPanel', () => ({ CallNotesPanel: () => <div data-testid="notes" /> }));
vi.mock('@/features/calls/OperatorRecordingControls', () => ({
  useOperatorRecording: () => ({}), RecordingStatusStrip: () => null, RecordingToolbarButton: () => null,
}));
// The console holds the room: gone from the page, the operator is out of the call.
vi.mock('@/components/call-center/OperatorMediaConsole', () => ({
  default: function Console(props: ConsoleProps) {
    const first = useRef(props.callId);
    h.console = props;
    useEffect(() => {
      const id = first.current;
      h.log.push(`in ${id}`);
      return () => { h.log.push(`out ${id}`); };
    }, []);
    return <div data-testid="console">{props.callId}{props.statusSlot}</div>;
  },
}));

const { runBeforeSignOut } = await import('@/features/auth/beforeSignOut');
const { setNoteDraft, noteDraftOf } = await import('@/features/calls/callNoteDrafts');
const { DeskCallProvider } = await import('@/features/calls/DeskCallContext');
const LiveQueuePage = (await import('@/pages/app/call-center/LiveQueuePage')).default;

configure({ asyncUtilTimeout: 10_000 });
vi.setConfig({ testTimeout: 40_000, hookTimeout: 40_000 });

const AT = new Date(Date.now() - 30_000).toISOString();
function caller(id: string, name: string, over: Dict = {}) {
  const call = {
    id, workspace_id: 'ws-acme', state: 'pending', call_type: 'audio', visitor_name: name, visitor_email: null, visitor_phone: null,
    subject: null, page_url: null, page_title: null, origin: null, created_at: AT, end_reason: null, assigned_agent_id: null, metadata: {}, ...over,
  };
  h.calls[id] = call;
  return { id: `q-${id}`, call_session_id: id, state: 'queued', channel: 'audio', priority: 0, created_at: AT, call_session: call };
}

let go: (path: string) => void;
function Nav() { go = useNavigate(); return null; }
let update: () => void;
function mount() {
  const client = new QueryClient();
  const ui = () => (
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/acme/call-center/queue']}>
        <I18nProvider initialLocale="en" initialTranslations={en}>
          <DeskCallProvider>
            <Nav />
            <Routes>
              <Route path="/:slug/call-center/queue" element={<LiveQueuePage />} />
              <Route path="*" element={<p>Another page</p>} />
            </Routes>
          </DeskCallProvider>
        </I18nProvider>
      </MemoryRouter>
    </QueryClientProvider>
  );
  const view = render(ui());
  update = () => view.rerender(ui());
}
const rowOf = (name: string) => screen.getAllByText(name).map((el) => el.closest('.group')).find(Boolean) as HTMLElement;
const answerIn = (name: string) => within(rowOf(name)).getByRole('button', { name: en.callCenter.desk.answer }) as HTMLButtonElement;
const theWindow = () => document.querySelector('[data-desk-call="window"]') as HTMLElement | null;
const docked = () => !!screen.getByTestId('console').closest('[data-desk-call="docked"]');

/** On call A; B still waits. */
async function onCallA() {
  h.queue = [caller('a', 'Sara Ahmadi'), caller('b', 'Reza Karimi')];
  mount();
  await screen.findAllByText('Sara Ahmadi');
  fireEvent.click(answerIn('Sara Ahmadi'));
  await screen.findByTestId('console');
  Object.assign(h.calls.a, { state: 'active', assigned_agent_id: 'me' });
  h.queue = h.queue.slice(1);
  act(() => update());
  expect(h.log).toEqual(['in a']);
}

beforeEach(() => {
  h.queue = []; h.stillOn = []; h.calls = {}; h.log = []; h.events = []; h.toast.mockClear();
  h.accept = vi.fn(async (_ws: string, id: string) => ({ ok: true, token: `tok-${id}`, connect: { supported: true, provider: 'livekit' } }));
  h.end = vi.fn(async () => ({ ok: true }));
});
const ownScroll = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollIntoView');
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  if (ownScroll) Object.defineProperty(Element.prototype, 'scrollIntoView', ownScroll);
  else Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
});

describe('while a call is on', () => {
  it('a click on a waiting caller\'s row leaves the call and its details where they are', async () => {
    await onCallA();
    fireEvent.click(rowOf('Reza Karimi'));
    expect(h.log).toEqual(['in a']);
    expect(docked()).toBe(true);
    expect(screen.getAllByText('Sara Ahmadi').length).toBeGreaterThan(0);
  });

  it('no other caller can be answered, until it is over', async () => {
    await onCallA();
    expect(answerIn('Reza Karimi').disabled).toBe(true);
    expect(answerIn('Reza Karimi').title).toBe(en.callCenter.desk.finishCallFirst);
    fireEvent.click(answerIn('Reza Karimi'));
    expect(h.accept).toHaveBeenCalledTimes(1);

    h.calls.a.state = 'ended';
    act(() => (h.console as ConsoleProps).onEndedConfirmed());
    expect(h.log).toEqual(['in a', 'out a']);
    expect(screen.getByTestId('notes')).toBeTruthy();
    expect(answerIn('Reza Karimi').disabled).toBe(false);
    fireEvent.click(answerIn('Reza Karimi'));
    await waitFor(() => expect(h.log).toEqual(['in a', 'out a', 'in b']));
  });

  it('two callers answered at the same moment: only the first', async () => {
    h.queue = [caller('a', 'Sara Ahmadi'), caller('b', 'Reza Karimi')];
    mount();
    const [a, b] = [answerIn('Sara Ahmadi'), answerIn('Reza Karimi')];
    act(() => { a.click(); b.click(); });
    await screen.findByTestId('console');
    expect(h.accept.mock.calls.map((c) => c[1])).toEqual(['a']);
  });

  it('another page: it goes on in the window, never out of the document, and back at the desk', async () => {
    await onCallA();
    const el = screen.getByTestId('console');
    const removed: boolean[] = [];
    const removeChild = Node.prototype.removeChild;
    vi.spyOn(Node.prototype, 'removeChild').mockImplementation(function patched<T extends Node>(this: Node, child: T): T {
      removed.push(child.contains(el));
      return removeChild.call(this, child) as T;
    });
    expect(theWindow()?.hidden).toBe(true);

    act(() => go('/acme/contacts'));
    expect(screen.getByText('Another page')).toBeTruthy();
    expect(theWindow()?.hidden).toBe(false);
    expect(theWindow()?.contains(el)).toBe(true);
    const back = within(theWindow()!).getByRole('link', { name: en.callCenter.desk.backToDesk });
    // Made small it is still there.
    fireEvent.click(within(theWindow()!).getByRole('button', { name: 'Minimize call window' }));
    expect(el.isConnected).toBe(true);

    // The desk brings its place into view (jsdom has no scrolling of its own).
    const shown: Element[] = [];
    Element.prototype.scrollIntoView = function scrolled(this: Element) { shown.push(this); };
    fireEvent.click(back);
    await screen.findAllByText('Reza Karimi');
    expect(docked()).toBe(true);
    expect(shown.some((place) => place.contains(el))).toBe(true);
    expect(theWindow()?.hidden).toBe(true);
    expect(screen.getByTestId('console')).toBe(el);
    expect(removed.length).toBeGreaterThan(0);
    expect(removed).not.toContain(true);
    expect(h.log).toEqual(['in a']);
  });

  it('ended on another page: the window goes, and the desk asks for no notes later', async () => {
    await onCallA();
    act(() => go('/acme/contacts'));
    act(() => (h.console as ConsoleProps).onEndedConfirmed());
    expect(theWindow()).toBeNull();
    h.calls.a.state = 'ended';
    act(() => go('/acme/call-center/queue'));
    await screen.findAllByText('Reza Karimi');
    expect(screen.queryByTestId('notes')).toBeNull();
  });

  it('ended on another page with a note not saved: the desk still has it', async () => {
    await onCallA();
    act(() => setNoteDraft('a', 'Call back on Monday'));
    act(() => go('/acme/contacts'));
    act(() => (h.console as ConsoleProps).onEndedConfirmed());
    h.calls.a.state = 'ended';
    act(() => go('/acme/call-center/queue'));
    expect(await screen.findByTestId('notes')).toBeTruthy();
    // Another workspace's desk is not held by it.
    act(() => go('/other/call-center/queue'));
    expect(screen.queryByTestId('notes')).toBeNull();
    // Saved (or cleared), it closes with the desk; signed out, nothing is kept.
    act(() => go('/acme/call-center/queue'));
    expect(await screen.findByTestId('notes')).toBeTruthy();
    cleanup();
    expect(noteDraftOf('a')).toBe('');
  });

  it('made small, the window opens again when the console needs the operator', async () => {
    await onCallA();
    act(() => go('/acme/contacts'));
    fireEvent.click(within(theWindow()!).getByRole('button', { name: 'Minimize call window' }));
    expect(within(theWindow()!).queryByRole('button', { name: 'Minimize call window' })).toBeNull();
    act(() => (h.console as ConsoleProps).onAttention());
    expect(within(theWindow()!).getByRole('button', { name: 'Minimize call window' })).toBeTruthy();
  });

  it('another workspace\'s desk: the call stays in the window, and nobody is answered there', async () => {
    await onCallA();
    act(() => go('/other/call-center/queue'));
    expect(theWindow()?.contains(screen.getByTestId('console'))).toBe(true);
    expect(answerIn('Reza Karimi').disabled).toBe(true);
    expect(h.log).toEqual(['in a']);
  });

  it('closing the page is asked about, only while it is on', async () => {
    const asks = () => { const e = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; };
    await onCallA();
    expect(asks()).toBe(true);
    act(() => (h.console as ConsoleProps).onEndedConfirmed());
    expect(asks()).toBe(false);
  });
});

describe('the call opened in another tab of this operator', () => {
  it('closes here without asking for its notes, and the desk leads back to it', async () => {
    await onCallA();
    act(() => (h.console as ConsoleProps).onEndedConfirmed(true));
    expect(h.log).toEqual(['in a', 'out a']);
    expect(screen.queryByText(en.callCenter.desk.wrapUp)).toBeNull();
    expect(screen.getByRole('button', { name: en.callCenter.desk.returnToCall })).toBeTruthy();
  });

  it('a note not saved is still asked about', async () => {
    await onCallA();
    act(() => setNoteDraft('a', 'Call back on Monday'));
    act(() => (h.console as ConsoleProps).onEndedConfirmed(true));
    expect(screen.getByText(en.callCenter.desk.wrapUp)).toBeTruthy();
  });
});

describe('signing out during the call', () => {
  it('ends it first, while the session still may; nothing is ended once it is over', async () => {
    await onCallA();
    await act(async () => { await runBeforeSignOut(); });
    expect(h.end.mock.calls).toEqual([['ws-acme', 'a', true]]);
    act(() => (h.console as ConsoleProps).onEndedConfirmed());
    await runBeforeSignOut();
    expect(h.end).toHaveBeenCalledTimes(1);
  });

  it('one the operator opened somewhere else is left alone', async () => {
    await onCallA();
    act(() => (h.console as ConsoleProps).onElsewhere());
    await act(async () => { await runBeforeSignOut(); });
    expect(h.end).not.toHaveBeenCalled();
  });

  it('a call handed to the team waits for the team', async () => {
    await onCallA();
    h.calls.a = { ...h.calls.a, assigned_agent_id: null };
    act(() => update());
    h.end.mockRejectedValue(Object.assign(new Error('call_not_yours'), { code: 'call_not_yours' }));
    await act(async () => { await runBeforeSignOut(); });
    expect(h.end.mock.calls).toEqual([['ws-acme', 'a', true]]);
  });
});

describe('End in the console', () => {
  const end = () => act(async () => { await (h.console as ConsoleProps).onEnd(); });

  it('ends this operator\'s own call, and says when it could not', async () => {
    await onCallA();
    await end();
    expect(h.end).toHaveBeenCalledWith('ws-acme', 'a', true);
    h.end.mockRejectedValueOnce(Object.assign(new Error('end_failed'), { code: 'end_failed' }));
    await expect((h.console as ConsoleProps).onEnd()).rejects.toThrow('end_failed');
  });

  it('is done when the call was over already', async () => {
    await onCallA();
    h.end.mockRejectedValue(Object.assign(new Error('call_not_active'), { code: 'call_not_active' }));
    await end();
    expect(h.end).toHaveBeenCalledTimes(1);
  });

  it('joining again never takes the call out of a colleague\'s hands', async () => {
    await onCallA();
    await act(async () => { await (h.console as ConsoleProps).onReconnect(); });
    expect(h.accept).toHaveBeenLastCalledWith('ws-acme', 'a', true);
  });

  it('only leaves a call a colleague has taken over', async () => {
    await onCallA();
    h.calls.a = { ...h.calls.a, assigned_agent_id: 'colleague' };
    act(() => update());
    h.end.mockRejectedValue(Object.assign(new Error('call_not_yours'), { code: 'call_not_yours' }));
    await end();
    expect(h.end).toHaveBeenCalledWith('ws-acme', 'a', true);
  });

  it('ends one handed to the team that nobody has taken yet', async () => {
    await onCallA();
    h.calls.a = { ...h.calls.a, assigned_agent_id: null };
    act(() => update());
    await end();
    expect(h.end).toHaveBeenCalledWith('ws-acme', 'a', false);
  });
});

describe('a call in progress that is not open here', () => {
  const back = () => screen.queryByRole('button', { name: en.callCenter.desk.returnToCall });

  it('this operator\'s own, after a reload: the desk leads back to it', async () => {
    caller('a', 'Sara Ahmadi', { state: 'active', assigned_agent_id: 'me', call_type: 'video' });
    mount();
    expect(screen.getByText(en.callCenter.desk.callStillOn)).toBeTruthy();
    fireEvent.click(back()!);
    await screen.findByTestId('console');
    expect(h.accept).toHaveBeenCalledWith('ws-acme', 'a', true);
    expect(h.console).toMatchObject({ callId: 'a', callType: 'video', token: 'tok-a' });
    expect(back()).toBeNull();
  });

  it('one this operator handed over and nobody took yet: the desk leads back to it too', async () => {
    h.stillOn = [caller('a', 'Sara Ahmadi', { state: 'active', assigned_agent_id: 'colleague', transfer_from_agent_id: 'me' })];
    mount();
    fireEvent.click(back()!);
    await screen.findByTestId('console');
    expect(h.accept).toHaveBeenCalledWith('ws-acme', 'a', true);
  });

  it('a colleague\'s, or one already in the line as handed over: no second way in', async () => {
    caller('a', 'Sara Ahmadi', { state: 'active', assigned_agent_id: 'colleague' });
    h.queue = [{ ...caller('b', 'Reza Karimi', { state: 'active', assigned_agent_id: 'me' }), accepted_at: AT, last_routing_at: AT }];
    mount();
    await screen.findAllByText('Reza Karimi');
    expect(back()).toBeNull();
  });
});

describe('a call this operator handed over', () => {
  const shown = () => h.console as ConsoleProps;
  const event = (event_type: string, actor_id: string | null) => { h.events.push({ id: `e${h.events.length}`, event_type, actor_id }); };
  async function handedOver(to: string | null) {
    await onCallA();
    event('call_accepted', 'me');
    event('call_transferred', 'me');
    h.calls.a.assigned_agent_id = to;
    act(() => update());
  }

  it('waits for a colleague, and is left to the one who took it', async () => {
    await handedOver('bob');
    expect(screen.getByText(en.callCenter.transfer.waiting)).toBeTruthy();
    expect(shown().externalEndedReason).toBeNull();
    event('call_accepted', 'bob');
    act(() => update());
    expect(screen.queryByText(en.callCenter.transfer.waiting)).toBeNull();
    expect(shown().externalEndedReason).toBe('handed_over');
  });

  it('nobody took it: the operator is told that it is theirs again', async () => {
    await handedOver(null);
    expect(screen.getByText(en.callCenter.transfer.waiting)).toBeTruthy();
    h.calls.a.assigned_agent_id = 'me';
    act(() => update());
    expect(screen.queryByText(en.callCenter.transfer.waiting)).toBeNull();
    expect(h.toast).toHaveBeenCalledWith(expect.objectContaining({ title: en.callCenter.transfer.notTaken }));
    expect(shown().externalEndedReason).toBeNull();
  });

  it('taken: the desk says by whom, still takes a note, and has nothing that ends or moves their call', async () => {
    await handedOver('bob');
    h.events = [...h.events, { event_type: 'call_accepted', actor_id: 'bob' }];
    act(() => update());
    act(() => (h.console as ConsoleProps).onEndedConfirmed(false));
    const { desk, queue } = en.callCenter;
    expect(screen.getByText(desk.wrapUp)).toBeTruthy();
    expect(screen.getByText(desk.handedOverTo.replace('{{name}}', 'Bob Green'))).toBeTruthy();
    expect(screen.queryByText(desk.wrapUpHint)).toBeNull();
    expect(screen.getByTestId('notes')).toBeTruthy();
    expect(screen.queryByRole('button', { name: queue.end, hidden: true })).toBeNull();
    // On a phone it is still first: the numbers follow it.
    expect(screen.getByText(queue.liveDesk).closest('[data-page="call-center-live"] > *')!.className).toContain('max-md:order-last');
    // Moved by a lead: the operator is not told that they did it.
    h.events = h.events.map((e) => (e.event_type === 'call_transferred' ? { ...e, actor_id: 'lead' } : e));
    act(() => update());
    expect(screen.getByText(desk.nowWith.replace('{{name}}', 'Bob Green'))).toBeTruthy();
    // And once it is over, it is over.
    h.calls.a = { ...h.calls.a, state: 'ended' };
    act(() => update());
    expect(screen.getByText(desk.wrapUpHint)).toBeTruthy();
  });

  it('taken over by a lead, with no hand-over: the console stays as it is', async () => {
    await onCallA();
    event('call_accepted', 'me');
    event('call_accepted', 'lead');
    h.calls.a.assigned_agent_id = 'lead';
    act(() => update());
    expect(shown().externalEndedReason).toBeNull();
    expect(screen.queryByText(en.callCenter.transfer.waiting)).toBeNull();
  });
});
