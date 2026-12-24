/**
 * A hang-up while the browser still asks for the devices (useLiveKitCall,
 * the visitor and colleague calls of the panel) ends that connect: what is
 * allowed afterwards is closed, not published or asked for again, and the
 * next call connects without waiting for it. The visitor's side is
 * src/test/widget/chatCallAttempts.test.ts.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';

type Track = { kind: string; stopped: boolean; stop(): void };
const lk = vi.hoisted(() => ({
  /** What each request for devices waits for, in order; none: allowed at once. */
  prompts: [] as Promise<void>[],
  rooms: [] as Array<{ tracks: Track[]; asked: string[]; published: string[]; off: string[] }>,
}));

vi.mock('livekit-client', () => {
  class FakeRoom {
    tracks: Track[] = [];
    asked: string[] = [];
    published: string[] = [];
    off: string[] = [];
    remoteParticipants = new Map();
    localParticipant = {
      videoTrackPublications: new Map(),
      isCameraEnabled: false,
      isMicrophoneEnabled: false,
      createTracks: async (o: { audio?: unknown; video?: unknown }) => {
        await (lk.prompts.shift() ?? Promise.resolve());
        const made = (['audio', 'video'] as const).filter((k) => o[k]).map((kind): Track => ({ kind, stopped: false, stop() { this.stopped = true; } }));
        this.tracks.push(...made);
        return made;
      },
      publishTrack: async (t: Track) => { this.published.push(t.kind); return {}; },
      setMicrophoneEnabled: (on: boolean) => { (on ? this.asked : this.off).push('audio'); return on ? Promise.resolve() : new Promise(() => {}); },
      setCameraEnabled: async (on: boolean) => { (on ? this.asked : this.off).push('video'); if (!on) throw new Error('gone'); },
    };
    constructor() { lk.rooms.push(this); }
    on() { return this; }
    async connect() {}
    async disconnect() {}
  }
  return {
    Room: FakeRoom,
    RoomEvent: new Proxy({}, { get: (_t, key) => String(key) }),
    Track: { Kind: { Audio: 'audio', Video: 'video' }, Source: { Camera: 'camera', Microphone: 'microphone' } },
    VideoPresets: { h360: {}, h540: {}, h720: { resolution: { width: 1280, height: 720 } }, h1080: {} },
  };
});

const { useLiveKitCall } = await import('@/hooks/useLiveKitCall');

const INPUT = { wsUrl: 'wss://lk.example.test', token: 'lk-token' };
beforeEach(() => {
  lk.prompts = [];
  lk.rooms = [];
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => { vi.restoreAllMocks(); });

function asking() {
  let allow: () => void = () => {};
  let refuse: (e: unknown) => void = () => {};
  lk.prompts.push(new Promise<void>((r, j) => { allow = r; refuse = j; }));
  return { allow: () => allow(), refuse: (e: unknown) => refuse(e) };
}

describe('operator: a hang-up while the browser asks for the devices', () => {
  it.each(['allowed', 'refused'] as const)('%s afterwards: nothing is opened, and it is no failed call', async (answer) => {
    const prompt = asking();
    const { result } = renderHook(() => useLiveKitCall({ publishMic: true, publishCamera: true }));
    let first: Promise<void> = Promise.resolve();
    await act(async () => { first = result.current.connect(INPUT); });
    await act(async () => { await result.current.disconnect('explicit_hangup'); });
    await act(async () => {
      if (answer === 'allowed') prompt.allow(); else prompt.refuse(new DOMException('Permission denied', 'NotAllowedError'));
      await first;
    });
    const [room] = lk.rooms;
    expect(room.published).toEqual([]);
    expect(room.asked, 'not asked for again').toEqual([]);
    expect(room.tracks.filter((t) => !t.stopped)).toEqual([]);
    expect(result.current.state).toBe('disconnected');
    expect(result.current.error).toBeNull();
  });

  it('the next call connects, and the answer to the old request does not touch it', async () => {
    const prompt = asking();
    const { result } = renderHook(() => useLiveKitCall({ publishMic: true }));
    let first: Promise<void> = Promise.resolve();
    await act(async () => { first = result.current.connect(INPUT); });
    await act(async () => { await result.current.disconnect('explicit_hangup'); });
    await act(async () => { await result.current.connect(INPUT); });
    expect(lk.rooms).toHaveLength(2);
    expect(result.current.state).toBe('connected');
    await act(async () => { prompt.allow(); await first; });
    expect(lk.rooms[1].published).toEqual(['audio']);
    expect(lk.rooms[1].tracks.filter((t) => t.stopped)).toEqual([]);
    expect(result.current.state).toBe('connected');
  });
});

describe('operator: a call on its way out', () => {
  it('turns the microphone and the camera off at once, whatever the room answers', async () => {
    const { result } = renderHook(() => useLiveKitCall({ publishMic: true, publishCamera: true }));
    await act(async () => { await result.current.connect(INPUT); });
    expect(result.current.micEnabled && result.current.cameraEnabled).toBe(true);
    await act(async () => { result.current.stopSending(); });
    expect(lk.rooms[0].off).toEqual(['audio', 'video']);
    expect(result.current.micEnabled || result.current.cameraEnabled).toBe(false);
  });
});
