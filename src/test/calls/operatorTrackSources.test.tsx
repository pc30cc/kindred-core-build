/**
 * Whose picture is whose in the panel's calls: a person's picture is their
 * camera, found by its source, in whichever order it and a shared screen
 * were published, on both sides of the call (docs/visitor-widget/P7.md §9).
 * In useLiveKitCall (the chat's and the colleagues' calls), in the call
 * center's console, and in the colleague call's window, which shows no
 * screen and offers none.
 *
 * @vitest-environment jsdom
 */
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';

vi.mock('livekit-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('livekit-client')>()),
  Room: (await import('./fakeShareRoom')).FakeShareRoom,
}));
vi.mock('@/lib/livekit-loader', () => ({ loadLiveKitClient: () => import('livekit-client') }));
vi.mock('@/lib/apiBase', () => ({ API_BASE: '' }));

const { FakeShareRoom, ShownTrack, VISITOR, captureScreens, serve } = await import('./fakeShareRoom');
const { publicationOf, trackRole } = await import('@/features/calls/trackSources');
const { remoteDevices } = await import('@/features/calls/remoteDevices');
const { useLiveKitCall } = await import('@/hooks/useLiveKitCall');
const { OperatorMediaConsole } = await import('@/components/call-center/OperatorMediaConsole');
const { default: TeamCallOverlay } = await import('@/features/teamCalls/TeamCallOverlay');
const { TeamCallContext } = await import('@/features/teamCalls/teamCallState');
const { I18nProvider } = await import('@/i18n');
const { default: en } = await import('@/i18n/locales/en');

type Shown = InstanceType<typeof ShownTrack>;
const room = () => FakeShareRoom.last;
const settle = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const inPage = (track: Shown) => [...track.shownIn].filter((el) => el.isConnected);
const show = (ui: ReactElement) => render(<I18nProvider initialLocale="en" initialTranslations={en}>{ui}</I18nProvider>);

/** A person's camera and the screen they show, one after the other. */
const ORDERS = [['camera', 'screen_share'], ['screen_share', 'camera']] as const;
function sends(who: ReturnType<ReturnType<typeof room>['join']>, order: readonly string[]) {
  const tracks: Record<string, Shown> = {};
  act(() => { for (const source of order) tracks[source] = room().shows(who, source); });
  return { camera: tracks.camera, screen: tracks.screen_share };
}

let restore: () => void;
beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-27T10:00:00Z') });
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(async () => undefined);
  restore = captureScreens();
  FakeShareRoom.made = [];
});
afterEach(async () => {
  cleanup();
  await vi.advanceTimersByTimeAsync(0);
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  restore();
});

describe('what a track is', () => {
  it('goes by its source; one that names none by its kind, as before', () => {
    const pubs = [
      { kind: 'video', source: 'screen_share' }, { kind: 'audio', source: 'screen_share_audio' },
      { kind: 'video', source: 'camera' }, { kind: 'audio', source: 'microphone' }, { kind: 'video' }, { kind: 'audio' },
    ];
    expect(pubs.map(trackRole)).toEqual(['screen', null, 'camera', 'microphone', 'camera', 'microphone']);
    expect([publicationOf(pubs, 'camera'), publicationOf(pubs, 'microphone'), publicationOf(pubs, 'screen')]).toEqual([pubs[2], pubs[3], pubs[0]]);
    expect(publicationOf([], 'camera')).toBeUndefined();
    expect(publicationOf(null, 'camera')).toBeUndefined();
  });

  it.each(ORDERS)('the other side\'s camera is said to be on or off by the camera alone (%s, %s)', (...order) => {
    const pub = { camera: { kind: 'video', source: 'camera', isMuted: true }, screen_share: { kind: 'video', source: 'screen_share', isMuted: false } };
    expect(remoteDevices(order.map((source) => pub[source]))).toEqual({ mic: 'none', cam: 'off' });
    expect(remoteDevices([pub.screen_share])).toEqual({ mic: 'none', cam: 'none' });
    pub.camera.isMuted = false;
    pub.screen_share.isMuted = true;
    expect(remoteDevices(order.map((source) => pub[source]))).toEqual({ mic: 'none', cam: 'on' });
  });
});

describe('useLiveKitCall', () => {
  async function joined(publishCamera = true) {
    const { result } = renderHook(() => useLiveKitCall({ publishMic: true, publishCamera }));
    await act(async () => { await result.current.connect({ wsUrl: 'wss://lk.test', token: 't' }); });
    return result;
  }

  it.each(ORDERS)('their picture is their camera, and the screen has its own name (%s, %s)', async (...order) => {
    const call = await joined();
    let visitor!: ReturnType<ReturnType<typeof room>['join']>;
    act(() => { visitor = room().join(VISITOR); });
    const { camera, screen: theirs } = sends(visitor, order);
    expect(call.current.remote).toHaveLength(1);
    expect(call.current.remote[0]).toMatchObject({ videoTrack: camera, screenTrack: theirs, devices: { mic: 'none', cam: 'on' } });
    act(() => { room().hides(visitor, camera); });
    expect(call.current.remote[0]).toMatchObject({ videoTrack: null, screenTrack: theirs, devices: { cam: 'none' } });
    act(() => { room().hides(visitor, theirs); });
    expect(call.current.remote[0]).toMatchObject({ videoTrack: null, screenTrack: null });
  });

  it.each([true, false])('a screen shown from here is not this side\'s camera, nor switches it (camera on: %s)', async (on) => {
    const call = await joined(on);
    const mine = on ? room().camera : null;
    expect(call.current).toMatchObject({ cameraEnabled: on, localVideoTrack: mine });
    const track = new ShownTrack('TR_mine');
    await act(async () => { await room().localParticipant.publishTrack(track, { source: 'screen_share' }); });
    expect(call.current).toMatchObject({ cameraEnabled: on, micEnabled: true, localVideoTrack: mine });
    // Switched while it is shown: still the camera's own.
    await act(async () => { await call.current.toggleCamera(); });
    expect(call.current.cameraEnabled).toBe(!on);
    if (!on) expect(call.current.localVideoTrack).toBe(room().camera);
    await act(async () => { await room().localParticipant.unpublishTrack(track, true); });
    expect(call.current).toMatchObject({ cameraEnabled: !on, micEnabled: true });
  });

  it('hands its room over while the call is joined, and never after', async () => {
    const call = await joined();
    expect(call.current.room).toBe(room());
    await act(async () => { await call.current.disconnect('explicit_hangup'); });
    expect(call.current.room).toBeNull();
    const again = await joined();
    // Lost for good, with nobody having closed it.
    act(() => { room().emit('disconnected', undefined); });
    expect(again.current.room).toBeNull();
  });
});

describe('the call center\'s console', () => {
  const VIEW = { holder: null, mine: false, blocked: null };
  async function onCall(screen_share?: typeof VIEW) {
    serve([['GET', /screen-share$/, () => ({ body: { screen_share: VIEW } })]]);
    show(
      <OperatorMediaConsole
        callId="call-1" callType="video" token="t" visitorName="Sara" onEnd={async () => {}}
        connect={{ supported: true, provider: 'livekit', server_url: 'wss://lk.test', room_id: 'room-1', ...(screen_share ? { screen_share } : {}) }}
      />,
    );
    await settle();
    let visitor!: ReturnType<ReturnType<typeof room>['join']>;
    act(() => { visitor = room().join(VISITOR); });
    return visitor;
  }

  it.each(ORDERS)('the visitor\'s picture is their camera (%s, %s)', async (...order) => {
    const visitor = await onCall(VIEW);
    const { camera, screen: theirs } = sends(visitor, order);
    const [person] = inPage(camera);
    expect(inPage(camera)).toHaveLength(1);
    expect(inPage(theirs)).toHaveLength(1);
    expect(inPage(theirs)[0].closest('[data-screen-share-view]')).not.toBeNull();
    expect(person.closest('[data-screen-share-view]')).toBeNull();
    // Their camera off is said of the camera, whatever the screen does.
    act(() => {
      visitor.trackPublications.get(camera.sid)!.isMuted = true;
      room().emit('trackMuted', visitor.trackPublications.get(camera.sid), visitor);
    });
    expect((person as HTMLElement).style.display).toBe('none');
    expect(screen.getByText(en.callCenter.console.visitorCameraOff)).toBeTruthy();
    expect(inPage(theirs)).toHaveLength(1);
  });

  it('a screen in a call that shows none is nobody\'s picture', async () => {
    const visitor = await onCall();
    const { screen: theirs } = sends(visitor, ['screen_share']);
    expect(inPage(theirs)).toEqual([]);
    expect(document.querySelector('[data-console="remote-face"]')).not.toBeNull();
  });

  it('this side\'s picture is its camera, switched off and on again while a screen is shown from here', async () => {
    await onCall(VIEW);
    const mine = inPage(room().camera);
    expect(mine).toHaveLength(1);
    const track = new ShownTrack('TR_mine');
    // First in the room's list, as it is after the camera was opened again.
    const { videoTrackPublications: videos } = room().localParticipant;
    const [[sid, camera]] = [...videos];
    videos.clear();
    await act(async () => { await room().localParticipant.publishTrack(track, { source: 'screen_share' }); });
    videos.set(sid, camera);
    for (const name of [en.callCenter.console.cameraOn, en.callCenter.console.cameraOff]) {
      await act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
    }
    expect(room().localParticipant.setCameraEnabled.mock.calls.map(([on]) => on)).toEqual([true, false, true]);
    expect(inPage(room().camera)).toEqual(mine);
    expect(inPage(track)).toEqual([]);
  });
});

describe('a colleague call', () => {
  it.each(['video', 'audio'] as const)('(%s) shows the colleague\'s camera, never a screen, and has no word of sharing', async (channel) => {
    // Even with an answer that had one.
    const server = serve([['POST', /^\/api\/team-calls\/tc-1\/token$/, () => ({ body: {
      token: 't', ws_url: 'wss://lk.test', turn: { urls: [] }, ice_policy: 'all', screen_share: { holder: null, mine: false, blocked: null },
    } })]]);
    const nothing = vi.fn(async () => undefined);
    const session = {
      key: 'k', call: { id: 'tc-1', rang_at: null }, role: 'caller', channel, workspaceId: 'ws-1', phase: 'connecting', withCamera: channel === 'video', notice: null,
      peer: { user_id: 'u-2', name: 'Daniel Carter', avatar_url: null },
    };
    const markJoined = vi.fn();
    const failJoin = vi.fn(async () => undefined);
    const value = {
      session, placeCall: nothing, answer: nothing, decline: nothing, hangUp: nothing, markJoined, failJoin,
      removedFromRoom: vi.fn(), dismiss: vi.fn(), ringShown: vi.fn(),
    } as unknown as NonNullable<Parameters<typeof TeamCallContext.Provider>[0]['value']>;
    show(<TeamCallContext.Provider value={value}><TeamCallOverlay /></TeamCallContext.Provider>);
    await settle();
    expect([markJoined.mock.calls.length, failJoin.mock.calls.length]).toEqual([1, 0]);
    let colleague!: ReturnType<ReturnType<typeof room>['join']>;
    act(() => { colleague = room().join('internal:1111111111111111', {}); });
    const { camera, screen: theirs } = sends(colleague, channel === 'video' ? ['screen_share', 'camera'] : ['screen_share']);
    expect(theirs.shownIn.size).toBe(0);
    if (camera) expect(inPage(camera).some((el) => el.hasAttribute('data-remote-video'))).toBe(true);
    await settle(60_000);
    const sharing = Object.values(en.callShare).filter((words): words is string => typeof words === 'string');
    const page = document.body;
    expect([...page.querySelectorAll('button')].map((b) => b.getAttribute('aria-label') ?? b.textContent).filter((name) => sharing.includes(name ?? ''))).toEqual([]);
    expect(page.innerHTML).not.toMatch(/data-screen-share/);
    expect(server.asked.map((a) => a.path)).toEqual(['/api/team-calls/tc-1/token']);
    expect(room().localParticipant.createScreenTracks).not.toHaveBeenCalled();
  });
});
