/**
 * The older Windows app's call window: what "End" does at every stage.
 *
 * One call window is one attempt. While the invitation waits, "End" withdraws
 * it; when the visitor had joined just before, the server says so and the app
 * goes on to that call. Once the operator has ended an attempt, nothing it was
 * still waiting for opens a room, the microphone or the camera.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { EventEmitter } from 'node:events';
import { answer, installWebyar, loadWindowsApp, offline, type WindowsAnswer, type WindowsRequest } from './windowsElectron';

const pass = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const later = <T,>() => {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((a, b) => { resolve = a; reject = b; });
  return { promise, resolve, reject };
};

let connecting: ReturnType<typeof later<void>> | null;
let rooms: FakeRoom[];
class FakeRoom extends EventEmitter {
  state = 'disconnected';
  remoteParticipants = new Map();
  microphone = false;
  camera = false;
  localParticipant = {
    videoTrackPublications: new Map(),
    trackPublications: new Map(),
    setMicrophoneEnabled: async (on: boolean) => { this.microphone = on; },
    setCameraEnabled: async (on: boolean) => { this.camera = on; },
  };
  constructor() { super(); rooms.push(this); }
  async connect() { if (connecting) await connecting.promise; this.state = 'connected'; }
  async disconnect() { this.state = 'disconnected'; this.microphone = false; this.camera = false; }
}
const enumOf = (...names: string[]) => Object.fromEntries(names.map((n) => [n, n]));
const LIVEKIT = {
  Room: FakeRoom,
  RoomEvent: enumOf('TrackSubscribed', 'TrackUnsubscribed', 'LocalTrackPublished', 'LocalTrackUnpublished', 'TrackMuted', 'TrackUnmuted', 'ParticipantDisconnected', 'Reconnecting', 'Reconnected', 'Disconnected'),
  ConnectionState: { Connected: 'connected' },
  Track: { Kind: { Audio: 'audio', Video: 'video' } },
  LogLevel: { info: 2 },
  setLogLevel: () => undefined,
  setLogExtension: () => undefined,
};

const INVITATION = '/api/call-invitations/inv-1';
let server: { status: string; call_session_id: string | null };
/** What a request answers instead of the server above. */
let instead: Record<string, () => WindowsAnswer | Promise<WindowsAnswer>>;

async function ring(channel: 'audio' | 'video' = 'video') {
  const page = installWebyar((req: WindowsRequest) => {
    if (instead[req.path]) return instead[req.path]();
    const invitation = () => answer({ invitation: { id: 'inv-1', channel, ...server } });
    if (req.path === INVITATION) return invitation();
    if (req.path === `${INVITATION}/cancel`) {
      if (server.status === 'pending') server.status = 'cancelled';
      return invitation();
    }
    if (req.path === '/api/calls/call-1/token') return answer({ token: 't', ws_url: 'wss://rt.example.com' });
    return answer({});
  });
  const { app, overlay } = loadWindowsApp(
    { app: 'renderer/src/store/app.ts', overlay: 'renderer/src/features/calls/CallOverlay.tsx' },
    { 'livekit-client': LIVEKIT, sonner: { toast: Object.assign(vi.fn(), { info: vi.fn(), error: vi.fn(), success: vi.fn() }) } },
  );
  app.useApp.setState({ call: { invitation: { id: 'inv-1', channel }, contactName: 'Visitor', conversationId: 'c-1' } });
  render(<overlay.CallOverlay />);
  await pass();
  return { page, call: () => app.useApp.getState().call };
}
const end = () => fireEvent.click(screen.getByRole('button', { name: 'End' }));

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  localStorage.setItem('app.language', 'en');
  rooms = [];
  connecting = null;
  instead = {};
  server = { status: 'pending', call_session_id: null };
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('Windows (Electron): the call window', () => {
  it('joins the call the visitor accepted, with the microphone and camera on', async () => {
    const { page } = await ring();
    server = { status: 'joined', call_session_id: 'call-1' };
    await pass(2000);
    expect(rooms).toHaveLength(1);
    expect(rooms[0]).toMatchObject({ state: 'connected', microphone: true, camera: true });
    end();
    await pass();
    expect(rooms[0]).toMatchObject({ state: 'disconnected', microphone: false });
    expect(page.sent('POST', '/api/calls/call-1/hangup')).toHaveLength(1);
  });

  it('withdraws an invitation that still waits, once, and joins nothing after', async () => {
    const { page, call } = await ring();
    end();
    await pass();
    expect(screen.getByText('Call ended')).toBeTruthy();
    await pass(10_000);
    expect(page.sent('POST', `${INVITATION}/cancel`)).toHaveLength(1);
    expect(rooms).toHaveLength(0);
    expect(call()).toBeNull();
  });

  it('goes on to the call when the visitor had joined just before "End"', async () => {
    const { page } = await ring();
    server = { status: 'joined', call_session_id: 'call-1' };
    end();
    await pass();
    expect(screen.queryByText('Call ended')).toBeNull();
    expect(rooms).toHaveLength(1);
    expect(rooms[0].state).toBe('connected');
    await pass(10_000);
    expect(rooms).toHaveLength(1);
    expect(page.sent('POST', '/api/calls/call-1/token')).toHaveLength(1);
    end();
    await pass();
    expect(page.sent('POST', '/api/calls/call-1/hangup')).toHaveLength(1);
    expect(screen.getByText('Call ended')).toBeTruthy();
  });

  it('takes a second "End" while it goes on to that call', async () => {
    connecting = later<void>();
    const { page } = await ring();
    server = { status: 'joined', call_session_id: 'call-1' };
    end();
    await pass();
    expect(rooms).toHaveLength(1);
    end();
    await pass();
    connecting.resolve();
    await pass(1000);
    expect(rooms[0]).toMatchObject({ state: 'disconnected', microphone: false });
    expect(page.sent('POST', '/api/calls/call-1/hangup')).toHaveLength(1);
  });

  it('ends for the operator when the withdrawal does not get through, and still settles it', async () => {
    const { page } = await ring();
    instead[`${INVITATION}/cancel`] = () => offline;
    end();
    await pass();
    expect(screen.getByText('Call ended')).toBeTruthy();
    // The visitor accepts before the withdrawal reaches the server.
    server = { status: 'joined', call_session_id: 'call-1' };
    delete instead[`${INVITATION}/cancel`];
    await pass(10_000);
    expect(rooms).toHaveLength(0);
    expect(page.sent('POST', '/api/calls/call-1/token')).toHaveLength(0);
    expect(page.sent('POST', '/api/calls/call-1/hangup')).toHaveLength(1);
  });

  it('opens no room when "End" comes while the join is being prepared', async () => {
    const { page } = await ring();
    const token = later<WindowsAnswer>();
    instead['/api/calls/call-1/token'] = () => token.promise;
    server = { status: 'joined', call_session_id: 'call-1' };
    await pass(2000);
    end();
    await pass();
    token.resolve(answer({ token: 't', ws_url: 'wss://rt.example.com' }));
    await pass(1000);
    expect(rooms).toHaveLength(0);
    expect(screen.getByText('Call ended')).toBeTruthy();
    expect(page.sent('POST', '/api/calls/call-1/hangup')).toHaveLength(1);
  });

  it('leaves the room and turns nothing on when "End" comes during the handshake', async () => {
    connecting = later<void>();
    const { page } = await ring();
    server = { status: 'joined', call_session_id: 'call-1' };
    await pass(2000);
    expect(rooms).toHaveLength(1);
    end();
    await pass();
    connecting.resolve();
    await pass(1000);
    expect(rooms[0]).toMatchObject({ state: 'disconnected', microphone: false, camera: false });
    expect(screen.getByText('Call ended')).toBeTruthy();
    expect(page.sent('POST', '/api/calls/call-1/hangup')).toHaveLength(1);
  });

  it('closes the microphone at once, whatever the server takes to answer', async () => {
    await ring();
    server = { status: 'joined', call_session_id: 'call-1' };
    await pass(2000);
    instead['/api/calls/call-1/hangup'] = () => later<WindowsAnswer>().promise;
    end();
    await pass();
    expect(rooms[0]).toMatchObject({ state: 'disconnected', microphone: false });
  });
});
