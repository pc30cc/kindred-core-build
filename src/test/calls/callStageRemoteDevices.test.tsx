/**
 * The other side of a call that switched its microphone or camera off
 * (CallStage: the Inbox's call card and window, the colleague call): said so,
 * with their photo or the person silhouette in the picture's place, and read
 * from the room by useLiveKitCall on joining and as it changes.
 *
 * @vitest-environment jsdom
 */
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, renderHook, screen } from '@testing-library/react';

type Handler = (...args: unknown[]) => void;
const lk = vi.hoisted(() => ({ room: null as unknown }));
vi.mock('livekit-client', () => {
  class Room {
    handlers = new Map<string, Handler[]>();
    localParticipant = {
      createTracks: async () => [], publishTrack: async () => ({}), setMicrophoneEnabled: async () => undefined, setCameraEnabled: async () => undefined,
      videoTrackPublications: new Map(), isCameraEnabled: false, isMicrophoneEnabled: true,
    };
    remoteParticipants = new Map();
    constructor() { lk.room = this; }
    on(event: string, fn: Handler) { this.handlers.set(event, [...(this.handlers.get(event) ?? []), fn]); return this; }
    emit(event: string, ...args: unknown[]) { (this.handlers.get(event) ?? []).forEach((fn) => fn(...args)); }
    async connect() { /* joined */ }
    async disconnect() { /* left */ }
  }
  return {
    Room, RoomEvent: new Proxy({}, { get: (_t, key) => String(key) }),
    Track: { Kind: { Audio: 'audio', Video: 'video' }, Source: { Camera: 'camera', Microphone: 'microphone' } },
    VideoPresets: { h360: {}, h540: {}, h720: { resolution: {} }, h1080: {} }, createLocalVideoTrack: vi.fn(),
  };
});
vi.mock('@/features/calls/cameraFacing', () => ({ enumerateCameras: async () => [], computeCanSwitchCamera: () => false }));

const { useLiveKitCall } = await import('@/hooks/useLiveKitCall');
const { VideoCallStage, AudioCallStage } = await import('@/features/calls/CallStage');
const { I18nProvider } = await import('@/i18n');
const { default: en } = await import('@/i18n/locales/en');
const MUTED = en.inbox['callSurface.remoteMuted'];
const CAMERA_OFF = en.inbox['callSurface.remoteCameraOff'];
const PAUSED = en.inbox['callSurface.videoPaused'];

type Remote = Parameters<typeof VideoCallStage>[0]['remote'];
type Devices = NonNullable<Remote[number]['devices']>;
const track = () => ({ sid: 't', attach: () => undefined, detach: () => undefined, mediaStreamTrack: {} });
const side = (devices: Devices, video = true) => [{
  participantSid: 'PA_1', identity: 'visitor:1', audioTrack: track(), videoTrack: video ? track() : null, devices,
}] as unknown as Remote;
const show = (ui: ReactElement) => render(<I18nProvider initialLocale="en" initialTranslations={en}>{ui}</I18nProvider>);

HTMLMediaElement.prototype.play = async () => undefined;
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('the call stage: the other side\'s devices', () => {
  it('both on: only the picture', () => {
    show(<VideoCallStage remote={side({ mic: 'on', cam: 'on' })} />);
    expect([MUTED, CAMERA_OFF, PAUSED].map((text) => screen.queryByText(text))).toEqual([null, null, null]);
  });

  it('camera off: the silhouette, or the colleague\'s photo, and the words; not a lost line', () => {
    const { container } = show(<VideoCallStage remote={side({ mic: 'off', cam: 'off' })} />);
    expect(screen.getByText(CAMERA_OFF)).toBeTruthy();
    expect(screen.getByText(MUTED)).toBeTruthy();
    expect(screen.queryByText(PAUSED)).toBeNull();
    expect(container.querySelector('[data-glyph="person"]')).not.toBeNull();
    cleanup();
    show(<VideoCallStage remote={side({ mic: 'on', cam: 'off' })} face={<b>photo</b>} />);
    expect(screen.getByText('photo')).toBeTruthy();
  });

  it('a camera that was never opened is said once it had time to', async () => {
    vi.useFakeTimers();
    show(<VideoCallStage remote={side({ mic: 'on', cam: 'none' }, false)} />);
    expect(screen.queryByText(CAMERA_OFF)).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(6_000); });
    expect(screen.getByText(CAMERA_OFF)).toBeTruthy();
  });

  it('a voice call says a muted microphone', () => {
    show(<AudioCallStage remote={side({ mic: 'off', cam: 'none' }, false)} />);
    expect(screen.getByText(MUTED)).toBeTruthy();
  });
});

describe('useLiveKitCall: the other side\'s devices', () => {
  it('are read on joining, and again on every change', async () => {
    const { result } = renderHook(() => useLiveKitCall({ publishMic: true, publishCamera: false }));
    await act(async () => { await result.current.connect({ wsUrl: 'wss://lk.example.test', token: 't' }); });
    const room = lk.room as { remoteParticipants: Map<string, unknown>; emit: Handler };
    const mic = { kind: 'audio', isMuted: true, track: track() };
    const pubs = new Map<string, unknown>([['mic', mic]]);
    room.remoteParticipants.set('PA_1', { sid: 'PA_1', identity: 'visitor:1', trackPublications: pubs });
    act(() => { room.emit('ParticipantConnected', { identity: 'visitor:1' }); });
    expect(result.current.remote[0].devices).toEqual({ mic: 'off', cam: 'none' });
    mic.isMuted = false;
    pubs.set('cam', { kind: 'video', isMuted: false });
    act(() => { room.emit('TrackPublished', {}, {}); });
    expect(result.current.remote[0].devices).toEqual({ mic: 'on', cam: 'on' });
    pubs.delete('cam');
    act(() => { room.emit('TrackUnpublished', {}, {}); });
    expect(result.current.remote[0].devices).toEqual({ mic: 'on', cam: 'none' });
  });
});
