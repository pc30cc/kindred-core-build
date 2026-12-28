/**
 * A screen shown in a call of the call center, in the operator's console
 * (DeskCallConsole over OperatorMediaConsole): the share lives with the call,
 * at the desk, in its window on another page and made small; a call is
 * recorded or shows a screen, never both, and each side of that is said; a
 * reconnect starts without a share, with what the server says then. Real
 * provider, console and clients; the room and the server are fakes.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom';
import type { ScreenShareView } from '../../../shared/callScreenShare';

vi.mock('@/lib/livekit-loader', () => ({
  loadLiveKitClient: async () => ({ ...(await import('livekit-client')), Room: (await import('./fakeShareRoom')).FakeShareRoom }),
}));
const h = vi.hoisted(() => ({ toast: vi.fn() }));
vi.mock('@/lib/apiBase', () => ({ API_BASE: '' }));
vi.mock('@/features/auth/AuthContext', () => ({ useAuth: () => ({ user: { id: 'me' } }) }));
vi.mock('@/hooks/use-toast', () => ({ toast: h.toast, useToast: () => ({ toasts: [] }) }));

const { FakeShareRoom, ShownTrack, VISITOR, captureScreens, serve } = await import('./fakeShareRoom');
const { DeskCallProvider, DeskCallSlot, useDeskCall } = await import('@/features/calls/DeskCallContext');
const { DeskCallConsole } = await import('@/features/calls/DeskCallConsole');
const { callLayer } = await import('@/features/calls/callLayer');
const { I18nProvider } = await import('@/i18n');
const { default: en } = await import('@/i18n/locales/en');

const S = en.callShare;
const FREE: ScreenShareView = { holder: null, mine: false, blocked: null };
const MINE: ScreenShareView = { holder: 'operator', mine: true, blocked: null };
const RECORDED: ScreenShareView = { holder: null, mine: false, blocked: 'call_recording' };
const refused = (error: string) => ({ status: 409, body: { error, code: error } });
const connect = (screen_share: ScreenShareView | null) => ({
  supported: true, provider: 'livekit', server_url: 'wss://lk.test', room_id: 'room-1', ...(screen_share ? { screen_share } : {}),
});

let shared: ScreenShareView;
let claim: () => { status?: number; body: unknown };
let recordingState: string;
let startRecording: () => { status?: number; body: unknown };
/** What another accept (the console's Reconnect) answers. */
let accepted: ReturnType<typeof connect>;
let server: ReturnType<typeof serve>;
let restore: () => void;

let go: (path: string) => void;
let desk: ReturnType<typeof useDeskCall>;
function Probe() { go = useNavigate(); desk = useDeskCall(); return null; }
const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
const settle = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const room = () => FakeShareRoom.last;
const at = (name: string) => [...document.querySelectorAll<HTMLElement>(`[data-screen-share-${name}]`)];
const one = (name: string) => { const all = at(name); expect(all).toHaveLength(1); return all[0]; };
const press = (el: HTMLElement) => act(async () => { fireEvent.click(el); });
const bar = () => at('live')[0] ?? null;
const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;
const record = () => button(en.callCenter.rec.start);

/** At the Live Desk, in a call the operator answered; the visitor is in it. */
async function onCall(view: ScreenShareView | null = FREE, callType = 'video') {
  render(
    <QueryClientProvider client={client}>
      <I18nProvider initialLocale="en" initialTranslations={en}>
        <MemoryRouter initialEntries={['/acme/call-center/queue']}>
          <DeskCallProvider>
            <Probe />
            <Routes>
              <Route path="/:slug/call-center/queue" element={<DeskCallSlot />} />
              <Route path="*" element={<p>Another page</p>} />
            </Routes>
          </DeskCallProvider>
        </MemoryRouter>
      </I18nProvider>
    </QueryClientProvider>,
  );
  act(() => {
    desk.start({ workspaceId: 'ws-1', slug: 'acme', callId: 'call-1', callType, visitorName: 'Sara', token: 'tok', connect: connect(view) }, DeskCallConsole);
  });
  await settle();
  let visitor!: ReturnType<ReturnType<typeof room>['join']>;
  act(() => { visitor = room().join(VISITOR); });
  await settle();
  return visitor;
}
async function sharing() {
  const visitor = await onCall();
  const track = new ShownTrack('TR_mine');
  room().picker = async () => [track];
  await press(one('start'));
  await act(async () => { room().allow(true); });
  await settle();
  expect(bar()).not.toBeNull();
  return { visitor, track };
}

vi.setConfig({ testTimeout: 40_000, hookTimeout: 40_000 });
beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-27T10:00:00Z') });
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(async () => undefined);
  restore = captureScreens();
  FakeShareRoom.made = [];
  window.sessionStorage.clear();
  h.toast.mockClear();
  shared = FREE;
  recordingState = 'disabled';
  accepted = connect(FREE);
  claim = () => ({ body: { screen_share: shared = MINE } });
  startRecording = () => { recordingState = 'pending'; return { body: { ok: true, recording_state: 'pending' } }; };
  server = serve([
    ['GET', /^\/api\/call-center\/calls\/call-1$/, () => ({ body: { call: { id: 'call-1', state: 'active', assigned_agent_id: 'me', visitor_name: 'Sara' }, events: [] } })],
    ['GET', /^\/api\/call-center\/settings$/, () => ({ body: { settings: {}, platform: {} } })],
    ['GET', /^\/api\/call-center\/calls\/call-1\/recording\/status$/, () => ({ body: {
      recording_state: recordingState, capability: { effective_enabled: true, consent_required: false },
    } })],
    ['POST', /^\/api\/call-center\/calls\/call-1\/recording\/start$/, () => startRecording()],
    ['POST', /^\/api\/call-center\/calls\/call-1\/accept$/, () => ({ body: { ok: true, token: 'tok-2', connect: accepted } })],
    ['POST', /^\/api\/call-center\/calls\/call-1\/end$/, () => ({ body: { ok: true } })],
    ['GET', /^\/api\/calls\/call-1\/screen-share$/, () => ({ body: { screen_share: shared } })],
    ['POST', /^\/api\/calls\/call-1\/screen-share$/, () => claim()],
    ['POST', /^\/api\/calls\/call-1\/screen-share\/stop$/, () => ({ body: { screen_share: shared = FREE } })],
  ]);
});
afterEach(async () => {
  cleanup();
  await vi.advanceTimersByTimeAsync(0);
  client.clear();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  restore();
});

describe('a call center call whose answer says nothing of a screen', () => {
  it('has no word of it, and asks for nothing', async () => {
    await onCall(null);
    expect(document.querySelector('[data-console="controls"]')).not.toBeNull();
    expect(document.body.innerHTML).not.toMatch(/data-screen-share/);
    await settle(60_000);
    expect(server.of('GET', /screen-share/)).toEqual([]);
    expect(record().disabled).toBe(false);
  });
});

describe('a call center call that may show a screen', () => {
  it('goes on away from the desk and made small, and one click ends it from anywhere', async () => {
    const { track } = await sharing();
    expect(server.of('POST', /\/screen-share$/).map((a) => a.body)).toEqual([{ sid: 'PA_me' }]);
    const live = () => {
      expect(track.mediaStreamTrack.readyState).toBe('live');
      expect(callLayer().contains(bar()!)).toBe(true);
      expect(bar()!.hasAttribute('data-call-surface')).toBe(true);
      return within(bar()!).getByRole('button', { name: S.stop });
    };
    live();
    act(() => { go('/acme/contacts'); });
    expect(document.querySelector('[data-desk-call="window"]')!.hasAttribute('hidden')).toBe(false);
    live();
    await press(button(en.inbox['callSurface.minimizeAria']));
    live();
    await settle(60_000);
    const stop = live();
    expect(room().localParticipant.createScreenTracks).toHaveBeenCalledTimes(1);
    expect(FakeShareRoom.made).toHaveLength(1);
    // The operator's own camera is in the picture of them, not the screen.
    expect([...room().camera.shownIn].filter((el) => el.isConnected)).toHaveLength(1);
    await press(stop);
    expect(track.mediaStreamTrack.readyState).toBe('ended');
    expect(bar()).toBeNull();
    expect(server.of('POST', /\/screen-share\/stop$/).map((a) => a.body)).toEqual([{ sid: 'PA_me', reason: 'stopped' }]);
    expect(room().state).toBe('connected');
  });

  it('End call ends it first', async () => {
    const { track } = await sharing();
    let sending: string | undefined;
    const ended = server.of('POST', /\/end$/).length;
    act(() => { fireEvent.click(button(en.callCenter.console.endCall)); sending = track.mediaStreamTrack.readyState; });
    expect(sending).toBe('ended');
    await settle();
    expect(server.of('POST', /\/end$/)).toHaveLength(ended + 1);
    expect(document.body.innerHTML).not.toMatch(/data-screen-share-(live|stop|start)/);
  });

  it.each(['video', 'audio'])('the visitor\'s screen in a %s call: above the people, whole, and none of them is taken for it', async (callType) => {
    const visitor = await onCall(FREE, callType);
    let camera: InstanceType<typeof ShownTrack> | null = null;
    let voice!: InstanceType<typeof ShownTrack>;
    let theirs!: InstanceType<typeof ShownTrack>;
    act(() => {
      theirs = room().shows(visitor, 'screen_share');
      voice = room().shows(visitor, 'microphone');
      if (callType === 'video') camera = room().shows(visitor, 'camera');
    });
    const picture = one('view').querySelector('video')!;
    expect(one('view').getAttribute('data-screen-share-view')).toBe('visitor');
    expect(theirs.shownIn).toEqual(new Set([picture]));
    expect(picture.className).toContain('object-contain');
    expect(picture.style.objectFit).toBe('');
    const face = document.querySelector('[data-console="remote-face"]');
    if (camera) {
      const [person] = (camera as InstanceType<typeof ShownTrack>).shownIn;
      expect(person.isConnected).toBe(true);
      expect(one('view').compareDocumentPosition(person) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(face).toBeNull();
    } else {
      expect(face).not.toBeNull();
    }
    const sound = [...voice.shownIn];
    act(() => { room().hides(visitor, theirs); });
    expect(at('view')).toEqual([]);
    expect([...voice.shownIn]).toEqual(sound);
    expect(sound[0].isConnected).toBe(true);
  });

  it('the visitor\'s screen can be asked for and ended from here', async () => {
    const visitor = await onCall();
    await press(one('ask'));
    expect(room().localParticipant.publishData).toHaveBeenCalledTimes(1);
    expect(one('said').textContent).toBe(S.waiting);
    act(() => { room().shows(visitor, 'screen_share'); });
    await press(within(one('view')).getByRole('button', { name: S.end }));
    expect(server.of('POST', /\/screen-share\/stop$/).map((a) => a.body)).toEqual([{ sid: 'PA_me', reason: 'stopped' }]);
  });

  it('a reconnect starts without it, and with what the server says of the call now', async () => {
    const { track } = await sharing();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    accepted = connect(RECORDED);
    shared = RECORDED;
    // This side's connection is lost for good.
    act(() => { room().state = 'disconnected'; room().emit('disconnected', undefined); });
    expect(track.mediaStreamTrack.readyState).toBe('ended');
    await press(button(en.callCenter.console.tryAgain));
    await settle();
    expect(FakeShareRoom.made).toHaveLength(2);
    act(() => { room().join(VISITOR); });
    expect(bar()).toBeNull();
    expect(room().localParticipant.createScreenTracks).not.toHaveBeenCalled();
    expect(one('start').getAttribute('aria-disabled')).toBe('true');
    expect(one('reason').textContent).toBe(S.why.call_recording);
    // ... and without any of it when the answer has no word of a screen.
    accepted = connect(null);
    act(() => { room().state = 'disconnected'; room().emit('disconnected', undefined); });
    await press(button(en.callCenter.console.tryAgain));
    await settle();
    expect(FakeShareRoom.made).toHaveLength(3);
    act(() => { room().join(VISITOR); });
    expect(document.body.innerHTML).not.toMatch(/data-screen-share/);
  });
});

describe('a call is recorded or shows a screen', () => {
  it('shown: Record cannot be pressed and says why; over: it can', async () => {
    await onCall();
    expect(record().disabled).toBe(false);
    expect(document.querySelector('[data-record-blocked]')).toBeNull();
    const track = new ShownTrack('TR_mine');
    room().picker = async () => [track];
    // From the click on, not only once the picture is there.
    await press(one('start'));
    expect(record().disabled).toBe(true);
    expect(document.getElementById(record().getAttribute('aria-describedby')!)!.textContent).toBe(S.recordBlocked);
    await act(async () => { room().allow(true); });
    await settle();
    expect(record().disabled).toBe(true);
    await press(one('live').querySelector('button')!);
    await settle();
    expect(record().disabled).toBe(false);
    expect(document.querySelector('[data-record-blocked]')).toBeNull();
  });

  it('shown by the visitor: the same', async () => {
    const visitor = await onCall();
    let theirs!: InstanceType<typeof ShownTrack>;
    act(() => { theirs = room().shows(visitor, 'screen_share'); });
    expect(record().disabled).toBe(true);
    act(() => { room().hides(visitor, theirs); });
    expect(record().disabled).toBe(false);
  });

  it.each(['pending', 'recording', 'finalizing'])('recording (%s): neither Share nor Ask, each with why, and Stop recording stays', async (state) => {
    recordingState = state;
    await onCall();
    await settle(4_000);
    for (const name of ['start', 'ask']) {
      expect(one(name).getAttribute('aria-disabled')).toBe('true');
      expect(document.getElementById(one(name).getAttribute('aria-describedby')!)!.textContent).toBe(S.why.call_recording);
    }
    await press(one('start'));
    await press(one('ask'));
    expect(room().localParticipant.createScreenTracks).not.toHaveBeenCalled();
    expect(room().localParticipant.publishData).not.toHaveBeenCalled();
    if (state === 'recording') expect(button(en.callCenter.rec.stop).disabled).toBe(false);
  });

  it('a recording being started here: Share waits for its answer already', async () => {
    let answer: () => void = () => {};
    await onCall();
    server = serve([
      ['POST', /recording\/start$/, () => new Promise((resolve) => { answer = () => resolve({ body: { ok: true } }); })],
      ['GET', /recording\/status$/, () => ({ body: { recording_state: recordingState, capability: { effective_enabled: true, consent_required: false } } })],
      ['GET', /screen-share$/, () => ({ body: { screen_share: FREE } })],
    ]);
    await press(record());
    expect(one('start').getAttribute('aria-disabled')).toBe('true');
    expect(one('reason').textContent).toBe(S.why.call_recording);
    // It did not start after all.
    await act(async () => { answer(); });
    await settle(4_000);
    expect(one('start').hasAttribute('aria-disabled')).toBe(false);
  });

  it('each of the server\'s two refusals has words of its own', async () => {
    await onCall();
    startRecording = () => refused('screen_share_active');
    await press(record());
    await settle();
    expect(h.toast).toHaveBeenCalledWith(expect.objectContaining({ title: en.callCenter.rec.startFailed, description: S.errors.screen_share_active }));
    claim = () => refused('call_recording');
    const track = new ShownTrack('TR_mine');
    room().picker = async () => [track];
    await press(one('start'));
    expect(track.mediaStreamTrack.readyState).toBe('ended');
    expect(one('said').textContent).toBe(S.why.call_recording);
    expect(bar()).toBeNull();
  });
});
