/**
 * The call centre console's devices (OperatorMediaConsole): the operator
 * chooses the microphone, the camera and the speaker during the call, on the
 * room itself; what they switched off stays off when the page is opened again
 * and the call joined again; the visitor's muted microphone and switched-off
 * camera are said; and the time is the call's own, wherever it was joined.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

type Handler = (...args: unknown[]) => void;
interface Pub { kind: string; isMuted: boolean; isSubscribed: boolean; track: unknown }
const lk = vi.hoisted(() => ({
  room: null as unknown,
  already: new Map<string, unknown>(),
  captured: [] as unknown[],
  switched: [] as unknown[][],
  /** Device ids that do not open. */
  broken: new Set<string>(),
}));
interface FakeRoom { remoteParticipants: Map<string, { identity: string; trackPublications: Map<string, Pub> }>; emit(event: string, ...args: unknown[]): void }

vi.mock('@/lib/livekit-loader', () => ({
  loadLiveKitClient: async () => {
    // As livekit-client 2: switching is the room's, never the participant's.
    class Room {
      state = 'connected';
      handlers = new Map<string, Handler[]>();
      localParticipant = {
        identity: 'operator:0000000000000000',
        audioTrackPublications: new Map(), videoTrackPublications: new Map(),
        createTracks: async (want: unknown) => { lk.captured.push(want); return []; },
        publishTrack: async () => ({}),
        setMicrophoneEnabled: async () => undefined,
        setCameraEnabled: async () => undefined,
      };
      remoteParticipants = new Map(lk.already);
      constructor() { lk.room = this; }
      on(event: string, fn: Handler) { this.handlers.set(event, [...(this.handlers.get(event) ?? []), fn]); return this; }
      emit(event: string, ...args: unknown[]) { (this.handlers.get(event) ?? []).forEach((fn) => fn(...args)); }
      async connect() { /* joined */ }
      disconnect() { /* left */ }
      async switchActiveDevice(kind: string, id: string, exact = true) {
        lk.switched.push([kind, id, exact]);
        if (lk.broken.has(id)) throw new DOMException('gone', 'NotFoundError');
        return true;
      }
    }
    return { Room, RoomEvent: new Proxy({}, { get: (_t, key) => String(key) }), Track: { Source: { Microphone: 'microphone', Camera: 'camera' } } };
  },
}));

const { OperatorMediaConsole } = await import('@/components/call-center/OperatorMediaConsole');
const { I18nProvider } = await import('@/i18n');
const { default: en } = await import('@/i18n/locales/en');
const C = en.callCenter.console;
const VISITOR = 'visitor:1';
const connect = { supported: true, provider: 'livekit', server_url: 'wss://lk.test', room_id: 'room-1' };

const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const room = () => lk.room as FakeRoom;
const pub = (kind: 'audio' | 'video', isMuted = false): Pub => ({
  kind, isMuted, isSubscribed: true,
  track: { kind, sid: `TR_${kind}`, attach: () => document.createElement(kind), detach: () => undefined },
});
function visitor(...pubs: Pub[]) {
  return { identity: VISITOR, trackPublications: new Map(pubs.map((p) => [p.kind, p])) };
}
function show(props: { callType?: string; connectedAt?: number | null; callId?: string } = {}) {
  return (
    <I18nProvider initialLocale="en" initialTranslations={en}>
      <OperatorMediaConsole
        callId={props.callId ?? 'call-1'} callType={props.callType ?? 'video'} connect={connect} token="t"
        visitorName="Sara" connectedAt={props.connectedAt} onEnd={async () => {}}
      />
    </I18nProvider>
  );
}
async function call(here: ReturnType<typeof visitor> | null, props: Parameters<typeof show>[0] = {}) {
  lk.already = new Map(here ? [[VISITOR, here]] : []);
  const view = render(show(props));
  await wait(0);
  return view;
}
const press = (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
const choose = (label: string, value: string) => act(async () => { fireEvent.change(screen.getByLabelText(label), { target: { value } }); });

const devices = [
  { kind: 'audioinput', deviceId: 'mic-2', label: 'Headset' }, { kind: 'videoinput', deviceId: 'cam-2', label: 'Desk camera' },
  { kind: 'audiooutput', deviceId: 'default', label: 'Default' }, { kind: 'audiooutput', deviceId: 'out-2', label: 'Headset out' },
];
const hadSink = 'setSinkId' in HTMLMediaElement.prototype;
beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-20T10:00:00Z') });
  vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { mediaDevices: { enumerateDevices: async () => devices } }));
  if (!hadSink) Object.defineProperty(HTMLMediaElement.prototype, 'setSinkId', { value: async () => undefined, configurable: true });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  sessionStorage.clear();
  lk.captured = []; lk.switched = []; lk.broken.clear();
  if (!hadSink) Reflect.deleteProperty(HTMLMediaElement.prototype, 'setSinkId');
});

describe('operator console: another device during the call', () => {
  it('the row of buttons stays at the bottom edge of what is in sight', async () => {
    await call(visitor(pub('audio'), pub('video')));
    const row = screen.getByRole('button', { name: /End call/ }).closest('[data-console="controls"]')!;
    expect(row.className).toContain('sticky bottom-0');
    // A box that hides its overflow would hold the row instead of the page.
    for (let box = row.parentElement; box; box = box.parentElement) expect(box.className).not.toMatch(/overflow-(hidden|auto|scroll)/);
  });

  it('the microphone, the camera and the speaker are switched in the room', async () => {
    await call(visitor(pub('audio'), pub('video')));
    await press(C.devices);
    expect(screen.queryByText(C.deviceSwitchUnsupported)).toBeNull();
    for (const [label, id] of [[C.micLabel, 'mic-2'], [C.cameraLabel, 'cam-2'], [C.speakerLabel, 'out-2']]) {
      expect((screen.getByLabelText(label) as HTMLSelectElement).disabled).toBe(false);
      await choose(label, id);
      expect((screen.getByLabelText(label) as HTMLSelectElement).value).toBe(id);
    }
    // Back to the system's own: no exact id to ask for.
    await choose(C.micLabel, '');
    expect(lk.switched).toEqual([
      ['audioinput', 'mic-2', true], ['videoinput', 'cam-2', true], ['audiooutput', 'out-2', true], ['audioinput', 'default', false],
    ]);
  });

  it('one that does not open: said, the one before is back, and the lists go on working', async () => {
    await call(visitor(pub('audio')));
    await press(C.devices);
    lk.broken.add('mic-2');
    await choose(C.micLabel, 'mic-2');
    expect(screen.getByRole('alert').textContent).toBe(C.deviceSwitchFailed);
    expect((screen.getByLabelText(C.micLabel) as HTMLSelectElement).value).toBe('');
    expect(lk.switched).toEqual([['audioinput', 'mic-2', true], ['audioinput', 'default', false]]);
    lk.broken.clear();
    await choose(C.micLabel, 'mic-2');
    expect(screen.queryByRole('alert')).toBeNull();
    expect((screen.getByLabelText(C.micLabel) as HTMLSelectElement).value).toBe('mic-2');
  });
});

describe('operator console: the page opened again during the call', () => {
  it('what the operator switched off is not opened again', async () => {
    const first = await call(visitor(pub('audio')));
    await press(C.mute);
    await press(C.cameraOn);
    first.unmount();
    lk.captured = [];
    await call(visitor(pub('audio')));
    expect(lk.captured).toEqual([]);
    expect(screen.getByRole('button', { name: C.unmute })).toBeTruthy();
    expect(screen.getByRole('button', { name: C.cameraOff })).toBeTruthy();
  });

  it('another call starts with both on', async () => {
    const first = await call(visitor());
    await press(C.mute);
    first.unmount();
    lk.captured = [];
    await call(visitor(), { callId: 'call-2' });
    expect(lk.captured).toEqual([{ audio: true, video: true }]);
  });

  it('the time is the call\'s, not since this page joined it', async () => {
    const view = await call(visitor(), { callType: 'voice', connectedAt: null });
    view.rerender(show({ callType: 'voice', connectedAt: Date.now() - 125_000 }));
    await wait(1_000);
    expect(screen.getAllByText('2:06').length).toBeGreaterThan(0);
  });
});

describe('operator console: what the visitor switched off', () => {
  const mutes = async (p: Pub, muted: boolean) => {
    p.isMuted = muted;
    await act(async () => { room().emit(muted ? 'TrackMuted' : 'TrackUnmuted', p, room().remoteParticipants.get(VISITOR)); });
  };

  it('a muted microphone is said, and no longer once it is on', async () => {
    const mic = pub('audio');
    await call(visitor(mic), { callType: 'voice' });
    expect(screen.queryByText(C.visitorMuted)).toBeNull();
    await mutes(mic, true);
    expect(screen.getByText(C.visitorMuted)).toBeTruthy();
    await mutes(mic, false);
    expect(screen.queryByText(C.visitorMuted)).toBeNull();
  });

  it('a camera that is off shows the visitor\'s face and says it, never a black stage', async () => {
    const cam = pub('video');
    await call(visitor(pub('audio'), cam));
    const face = () => document.querySelector('[data-console="remote-face"]');
    expect(face()).toBeNull();
    await mutes(cam, true);
    expect(face()).not.toBeNull();
    expect(screen.getByText(C.visitorCameraOff)).toBeTruthy();
    await mutes(cam, false);
    expect(face()).toBeNull();
  });

  it('is read at the moment of joining too', async () => {
    await call(visitor(pub('audio', true), pub('video', true)));
    expect(screen.getByText(C.visitorMuted)).toBeTruthy();
    expect(screen.getByText(C.visitorCameraOff)).toBeTruthy();
  });

  it('a device that never came is said once it had time to open', async () => {
    await call(visitor());
    expect(screen.queryByText(C.visitorMuted)).toBeNull();
    expect(screen.getByText(C.waitingVisitorVideo)).toBeTruthy();
    await wait(6_000);
    expect(screen.getByText(C.visitorMuted)).toBeTruthy();
    expect(screen.getByText(C.visitorCameraOff)).toBeTruthy();
  });
});
