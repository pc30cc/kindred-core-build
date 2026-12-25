/**
 * The call centre console stays in a live call while people come and go
 * (OperatorMediaConsole): a visitor who drops out of the room is waited for
 * and picked up again when they return, a colleague who leaves changes
 * nothing, and an operator whose own connection is lost is offered to join
 * again. A room the server closed still ends the console at once; one the
 * operator opened in another tab, or on their phone, is said to go on there.
 * A visitor who never comes is said to be missing, and only the operator ends
 * the call: the server keeps one with somebody in its room.
 * A microphone or a camera that does not open is shown as off, with the
 * reason, and the call goes on. One the operator switched off stays off when
 * they join again.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

type Handler = (...args: unknown[]) => void;
interface FakeRoom {
  remoteParticipants: Map<string, { identity: string; trackPublications: Map<string, never> }>;
  emit(event: string, ...args: unknown[]): void;
}
const lk = vi.hoisted(() => ({
  rooms: [] as unknown[],
  already: [] as string[],
  /** The DOMException name each device is refused with; none: it opens. */
  refused: {} as { mic?: string; cam?: string },
  /** The browser still asks about the devices; none: it answered already. */
  opening: null as Promise<unknown[]> | null,
  published: [] as unknown[],
  /** What each room was asked to open early, and what was turned on or off in it. */
  captured: [] as Array<{ audio: unknown; video: unknown }>,
  turned: [] as Array<[kind: 'mic' | 'cam', on: boolean, options?: unknown]>,
}));

vi.mock('@/lib/livekit-loader', () => ({
  loadLiveKitClient: async () => {
    class Room {
      state = 'connected';
      handlers = new Map<string, Handler[]>();
      localParticipant = {
        identity: 'operator:0000000000000000',
        audioTrackPublications: new Map(),
        videoTrackPublications: new Map(),
        createTracks: (want: { audio: unknown; video: unknown }) => { lk.captured.push(want); return lk.opening ?? Promise.resolve([]); },
        publishTrack: async (track: unknown) => { lk.published.push(track); return {}; },
        setMicrophoneEnabled: async (on: boolean, options?: unknown) => { lk.turned.push(['mic', on, options]); if (on && lk.refused.mic) throw new DOMException('refused', lk.refused.mic); },
        setCameraEnabled: async (on: boolean, options?: unknown) => { lk.turned.push(['cam', on, options]); if (on && lk.refused.cam) throw new DOMException('refused', lk.refused.cam); },
      };
      remoteParticipants = new Map(lk.already.map((identity) => [identity, { identity, trackPublications: new Map() }]));
      constructor() { lk.rooms.push(this); }
      on(event: string, fn: Handler) { this.handlers.set(event, [...(this.handlers.get(event) ?? []), fn]); return this; }
      emit(event: string, ...args: unknown[]) { (this.handlers.get(event) ?? []).forEach((fn) => fn(...args)); }
      async connect() { /* joined */ }
      disconnect() { /* left */ }
    }
    const RoomEvent = new Proxy({}, { get: (_t, key) => String(key) });
    return { Room, RoomEvent, Track: { Source: { Microphone: 'microphone', Camera: 'camera' } } };
  },
}));

const { OperatorMediaConsole } = await import('@/components/call-center/OperatorMediaConsole');
const { I18nProvider } = await import('@/i18n');
const { default: en } = await import('@/i18n/locales/en');
const PHASE = en.callCenter.console.phase;

const VISITOR = 'visitor:11111111-1111-1111-1111-111111111111';
const COLLEAGUE = 'operator:aaaaaaaaaaaaaaaa';
const connect = { supported: true, provider: 'livekit', server_url: 'wss://lk.test', room_id: 'room-1' };
const closed = vi.fn();
const asks = vi.fn();
const moved = vi.fn();
const onReconnect = vi.fn(async () => ({ token: 'token-2', connect }));

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { cleanup(); sessionStorage.clear(); vi.useRealTimers(); lk.rooms = []; lk.already = []; lk.refused = {}; lk.opening = null; lk.published = []; lk.captured = []; lk.turned = []; callType = 'audio'; ending = async () => {}; closed.mockClear(); asks.mockClear(); moved.mockClear(); onReconnect.mockClear(); });

const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const room = () => lk.rooms[lk.rooms.length - 1] as FakeRoom;
const joins = (identity: string) => act(async () => {
  const p = { identity, trackPublications: new Map<string, never>() };
  room().remoteParticipants.set(identity, p);
  room().emit('ParticipantConnected', p);
});
const leaves = (identity: string) => act(async () => {
  const p = room().remoteParticipants.get(identity);
  room().remoteParticipants.delete(identity);
  room().emit('ParticipantDisconnected', p);
});
const phaseShown = (label: string) => screen.queryAllByText(label).length > 0;

let callType = 'audio';
let ending: () => Promise<void> = async () => {};
const consoleOf = (externalEndedReason: 'handed_over' | null) => (
  <I18nProvider initialLocale="en" initialTranslations={en}>
    <OperatorMediaConsole
      callId="call-1" callType={callType} connect={connect} token="token-1" visitorName="Visitor"
      onEnd={() => ending()} onReconnect={onReconnect} onEndedConfirmed={closed} onElsewhere={moved} onAttention={asks} externalEndedReason={externalEndedReason}
    />
  </I18nProvider>
);
let view: ReturnType<typeof render>;
async function call(...inRoom: string[]) {
  lk.already = inRoom;
  view = render(consoleOf(null));
  await wait(0);
}

describe('operator console: who is in the room', () => {
  it('waits for a visitor who dropped out and goes on when they return', async () => {
    await call(VISITOR);
    expect(phaseShown(PHASE.visitor_connected)).toBe(true);
    await leaves(VISITOR);
    expect(phaseShown(PHASE.visitor_away)).toBe(true);
    await wait(20_000);
    expect(closed).not.toHaveBeenCalled();
    await joins(VISITOR);
    expect(phaseShown(PHASE.visitor_connected)).toBe(true);
    await wait(120_000);
    expect(closed).not.toHaveBeenCalled();
  });

  it('closes once the visitor has not come back', async () => {
    await call(VISITOR);
    await leaves(VISITOR);
    await wait(30_000);
    expect(phaseShown(PHASE.visitor_disconnected)).toBe(true);
    await wait(3_000);
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it('a visitor who returns while "Visitor left" shows is in the call again', async () => {
    await call(VISITOR);
    await leaves(VISITOR);
    await wait(31_000);
    await joins(VISITOR);
    await wait(60_000);
    expect(phaseShown(PHASE.visitor_connected)).toBe(true);
    expect(closed).not.toHaveBeenCalled();
  });

  it('a colleague who leaves changes nothing while the visitor is there', async () => {
    await call(VISITOR, COLLEAGUE);
    await leaves(COLLEAGUE);
    expect(phaseShown(PHASE.visitor_connected)).toBe(true);
    await wait(120_000);
    expect(closed).not.toHaveBeenCalled();
  });

  it('a call handed over is left once the colleague who took it is in the room', async () => {
    await call(VISITOR);
    view.rerender(consoleOf('handed_over'));
    await wait(20_000);
    expect(phaseShown(PHASE.visitor_connected)).toBe(true);
    await joins(COLLEAGUE);
    expect(phaseShown(PHASE.handed_over)).toBe(true);
    expect(screen.getByText(en.callCenter.console.handedOver)).toBeTruthy();
    await wait(5_000);
    expect(closed).toHaveBeenCalledTimes(1);
    expect(closed).toHaveBeenCalledWith(false);
  });

  it('a colleague in the room is not the visitor', async () => {
    await call(COLLEAGUE);
    expect(phaseShown(PHASE.waiting_for_visitor)).toBe(true);
    await joins(VISITOR);
    expect(phaseShown(PHASE.visitor_connected)).toBe(true);
    await leaves(VISITOR);
    expect(phaseShown(PHASE.visitor_away)).toBe(true);
  });

  it('a connection lost for good offers to join again', async () => {
    await call(VISITOR);
    await act(async () => { room().emit('Disconnected', undefined); });
    expect(phaseShown(PHASE.reconnect_failed)).toBe(true);
    await wait(10_000);
    expect(closed).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: en.callCenter.console.tryAgain }));
    await wait(0);
    expect(onReconnect).toHaveBeenCalledTimes(1);
    expect(lk.rooms.length).toBe(2);
    expect(phaseShown(PHASE.visitor_connected)).toBe(true);
    await wait(120_000);
    expect(closed).not.toHaveBeenCalled();
  });

  it('stays while joining again takes its time, and a refusal leaves the button', async () => {
    await call(VISITOR);
    await act(async () => { room().emit('Disconnected', undefined); });
    await wait(29_000);
    let refuse: (e: Error) => void = () => {};
    onReconnect.mockImplementationOnce(() => new Promise((_ok, no) => { refuse = no; }));
    fireEvent.click(screen.getByRole('button', { name: en.callCenter.console.tryAgain }));
    await wait(10_000);
    expect(closed).not.toHaveBeenCalled();
    await act(async () => { refuse(new Error('network')); });
    await wait(10_000);
    expect(closed).not.toHaveBeenCalled();
    await wait(20_000);
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it('a room the server closed ends the console at once', async () => {
    await call(VISITOR);
    await act(async () => { room().emit('Disconnected', 5); });
    expect(phaseShown(PHASE.visitor_disconnected)).toBe(true);
    await wait(3_000);
    expect(closed).toHaveBeenCalledTimes(1);
  });
});

describe('operator console: the call opened somewhere else by the same operator', () => {
  /** LiveKit's DisconnectReason for an identity that joined again. */
  const DUPLICATE_IDENTITY = 2;

  it('says at once that it goes on there, never that the visitor left', async () => {
    await call(VISITOR);
    await act(async () => { room().emit('Disconnected', DUPLICATE_IDENTITY); });
    expect(phaseShown(PHASE.elsewhere)).toBe(true);
    expect(phaseShown(en.callCenter.console.elsewhere)).toBe(true);
    expect(phaseShown(PHASE.visitor_disconnected)).toBe(false);
    expect(phaseShown(en.callCenter.console.visitorLeft)).toBe(false);
    expect(moved).toHaveBeenCalledTimes(1);
    await wait(5_000);
    // Closed as a call that goes on: nothing about it is over.
    expect(closed.mock.calls).toEqual([[true]]);
  });

  it('a call that is over is closed as one', async () => {
    await call(VISITOR);
    await act(async () => { room().emit('Disconnected', 5); });
    await wait(3_000);
    expect(closed.mock.calls).toEqual([[false]]);
    expect(moved).not.toHaveBeenCalled();
  });

  it('while the operator ends the call: it is ended', async () => {
    let done!: () => void;
    ending = () => new Promise<void>((resolve) => { done = resolve; });
    await call(VISITOR);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.callCenter.console.endCall })); });
    await act(async () => { room().emit('Disconnected', DUPLICATE_IDENTITY); });
    await act(async () => { done(); });
    expect(phaseShown(PHASE.ended_by_operator)).toBe(true);
    expect(phaseShown(en.callCenter.console.elsewhere)).toBe(false);
  });
});

describe('operator console: a visitor who never comes', () => {
  const late = () => screen.queryByText(en.callCenter.console.visitorLate);

  it('is said after a while, once, and the call is the operator\'s to end', async () => {
    await call(COLLEAGUE);
    await wait(44_000);
    expect(late()).toBeNull();
    expect(asks).not.toHaveBeenCalled();
    await wait(1_000);
    expect(late()).not.toBeNull();
    expect(asks).toHaveBeenCalledTimes(1);
    await wait(15 * 60_000);
    expect(phaseShown(PHASE.waiting_for_visitor)).toBe(true);
    expect(closed).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.callCenter.console.endCall })); });
    expect(phaseShown(PHASE.ended_by_operator)).toBe(true);
    expect(late()).toBeNull();
  });

  it('comes after all: the word goes', async () => {
    await call();
    await wait(50_000);
    expect(late()).not.toBeNull();
    await joins(VISITOR);
    expect(late()).toBeNull();
    // One who drops out later is waited for as before.
    await leaves(VISITOR);
    expect(late()).toBeNull();
    expect(phaseShown(PHASE.visitor_away)).toBe(true);
  });
});

describe('operator console: a device that does not open', () => {
  const C = en.callCenter.console;
  const press = (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });

  it.each(['NotFoundError', 'NotReadableError'])('the microphone (%s): shown as off, and it can be turned on later', async (name) => {
    lk.refused = { mic: name };
    await call(VISITOR);
    expect(phaseShown(PHASE.visitor_connected)).toBe(true);
    expect(screen.queryByRole('button', { name: C.mute })).toBeNull();
    expect(screen.getByRole('alert').textContent).toBe(C.error.microphone_unavailable);
    await press(C.unmute);
    expect(screen.getByRole('alert').textContent).toBe(C.error.microphone_unavailable);
    lk.refused = {};
    await press(C.unmute);
    expect(screen.getByRole('button', { name: C.mute })).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it.each([['NotAllowedError', C.error.camera_permission_denied], ['NotReadableError', C.error.camera_unavailable]])('the camera (%s): the call goes on, also when its button is pressed', async (name, text) => {
    callType = 'video';
    lk.refused = { cam: name };
    await call(VISITOR);
    expect(screen.getByRole('alert').textContent).toBe(text);
    await press(C.cameraOff);
    expect(screen.getByRole('alert').textContent).toBe(text);
    await wait(60_000);
    expect(phaseShown(PHASE.visitor_connected)).toBe(true);
    expect(closed).not.toHaveBeenCalled();
    lk.refused = {};
    await press(C.cameraOff);
    expect(screen.getByRole('button', { name: C.cameraOn })).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('ended while the browser still asks about the microphone: what opens then is closed again', async () => {
    let answer: (tracks: unknown[]) => void = () => {};
    lk.opening = new Promise((resolve) => { answer = resolve; });
    await call(VISITOR);
    await press(C.endCall);
    const microphone = { kind: 'audio', stop: vi.fn() };
    await act(async () => { answer([microphone]); });
    expect(microphone.stop).toHaveBeenCalledTimes(1);
    expect(lk.published).toEqual([]);
    expect(phaseShown(PHASE.ended_by_operator)).toBe(true);
  });
});

describe('operator console: joining again after a lost connection', () => {
  const C = en.callCenter.console;
  const press = (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
  const joinAgain = async () => {
    await act(async () => { room().emit('Disconnected', undefined); });
    lk.captured = [];
    lk.turned = [];
    await press(C.tryAgain);
    await wait(0);
    expect(lk.rooms.length).toBe(2);
    expect(phaseShown(PHASE.visitor_connected)).toBe(true);
  };

  it('a camera the operator switched off stays off, and the microphone is on', async () => {
    callType = 'video';
    await call(VISITOR);
    await press(C.cameraOn);
    await joinAgain();
    expect(lk.captured).toEqual([{ audio: true, video: false }]);
    expect(lk.turned.map(([kind]) => kind)).toEqual(['mic']);
    expect(screen.getByRole('button', { name: C.cameraOff })).toBeTruthy();
    expect(screen.getByRole('button', { name: C.mute })).toBeTruthy();
    await press(C.cameraOff);
    expect(screen.getByRole('button', { name: C.cameraOn })).toBeTruthy();
  });

  it('a microphone the operator muted stays muted until they turn it on', async () => {
    await call(VISITOR);
    await press(C.mute);
    await joinAgain();
    expect(lk.captured).toEqual([]);
    expect(lk.turned).toEqual([]);
    expect(screen.queryByRole('button', { name: C.mute })).toBeNull();
    await press(C.unmute);
    expect(lk.turned.map(([kind, on]) => [kind, on])).toEqual([['mic', true]]);
    expect(screen.getByRole('button', { name: C.mute })).toBeTruthy();
  });

  it('a device that was off because it did not open is tried again', async () => {
    callType = 'video';
    lk.refused = { mic: 'NotReadableError', cam: 'NotReadableError' };
    await call(VISITOR);
    lk.refused = {};
    await joinAgain();
    expect(lk.captured).toEqual([{ audio: true, video: true }]);
    expect(screen.getByRole('button', { name: C.mute })).toBeTruthy();
    expect(screen.getByRole('button', { name: C.cameraOn })).toBeTruthy();
  });
});

describe('operator console: the call\'s time and what it asks', () => {
  it('runs from when the visitor is in the call, and on over their return', async () => {
    await call();
    await wait(20_000);
    expect(phaseShown(PHASE.waiting_for_visitor)).toBe(true);
    expect(screen.queryByText(/^\d+:\d\d$/)).toBeNull();
    await joins(VISITOR);
    await wait(5_000);
    expect(screen.getAllByText('0:05').length).toBeGreaterThan(0);
    await leaves(VISITOR);
    await joins(VISITOR);
    await wait(5_000);
    expect(screen.getAllByText('0:10').length).toBeGreaterThan(0);
    expect(asks).not.toHaveBeenCalled();
  });

  it('says so when the operator has to join again', async () => {
    await call(VISITOR);
    await act(async () => { room().emit('Disconnected'); });
    expect(phaseShown(PHASE.reconnect_failed)).toBe(true);
    expect(asks).toHaveBeenCalledTimes(1);
  });
});
