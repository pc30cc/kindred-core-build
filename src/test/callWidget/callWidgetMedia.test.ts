/**
 * The media of a call, when something comes late or not at all.
 *
 *  - A visitor without a connection: the status poll fails in silence, never
 *    as an error on the customer's page.
 *  - The call's and the wait's clocks count from the server's times on the
 *    server's clock, whatever the visitor's device shows.
 *  - A microphone allowed after the hang-up is closed at once, and nothing
 *    asks for one for a call that is over.
 *  - The media client that arrives serves the call that waits for it now.
 *  - A call that cannot connect says so without a ring or a hold behind it.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  callRoutes, closeCallWidgets, fakeApi, mountCallWidget, settle,
  type ApiAnswer, type ApiRequest, type CallServerState, type Engine, type FakeLiveKitControls, type Mounted,
} from './mountCallWidget';

const NOW = Date.parse('2026-10-22T07:30:00Z');
const MINUTE = 60_000;
const iso = (t: number) => new Date(t).toISOString();

beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] }); });
afterEach(() => { closeCallWidgets(); vi.useRealTimers(); });

const next = async (ms = 5_000) => { await vi.advanceTimersByTimeAsync(ms); await settle(); };
const ringing = (m: Mounted) => m.context().audio.isActive();

interface Options {
  lk?: boolean | Partial<FakeLiveKitControls>;
  more?: (req: ApiRequest) => ApiAnswer | Promise<ApiAnswer> | undefined;
  /** What the server's clock reads (`server_time` of the status); none: a server that does not say. */
  serverNow?: () => number;
  /** When the call was asked for, on the server's clock. */
  createdAt?: number;
  mountExtra?: Record<string, unknown>;
}
/** A page that comes back to call `c1` (state `s.state`). */
function resumed(s: CallServerState, o: Options = {}) {
  const routes = callRoutes(s, o.more);
  const api = fakeApi(async (req) => {
    const a = await routes(req);
    if (o.serverNow && a && typeof a === 'object' && /\/status$/.test(req.path)) Object.assign(a.body as object, { server_time: iso(o.serverNow()) });
    return a as ApiAnswer;
  });
  const m = mountCallWidget({
    locale: 'en', now: NOW, liveKit: o.lk ?? true, fetch: api.fetch, mountExtra: o.mountExtra,
    bootstrap: {
      queue_experience: { ringback_enabled: true },
      active_call: { call_id: 'c1', state: s.state, session: 'S1', call_type: s.type ?? 'audio', created_at: iso(o.createdAt ?? NOW - MINUTE), queue_position: s.position ?? null },
    },
  });
  m.loadLinks();
  return { m, api, c: m.ctrl as unknown as Engine };
}

/** The client is not on the page: `arrive(ok)` answers the loader's hook. */
function slow() {
  const waiting: Array<(ok: boolean) => void> = [];
  const s: CallServerState = { state: 'active' };
  let n = 0;
  const p = resumed(s, {
    mountExtra: { loadLiveKitSdk: (cb: (ok: boolean) => void) => { waiting.push(cb); } },
    more: (req) => (req.path.endsWith('/calls/request') ? { body: { call_id: `n${++n}`, session: `N${n}`, queue_position: 1 } } : undefined),
  });
  const win = p.m.win as unknown as { LivekitClient?: unknown };
  const client = win.LivekitClient;
  delete win.LivekitClient;
  return { ...p, s, waiting, arrive: async (ok = true) => { if (ok) win.LivekitClient = client; for (const cb of waiting.splice(0)) cb(ok); await settle(); } };
}

describe('no connection while a call is on', () => {
  it.each<ApiAnswer>(['network', 'html'])('%s: the poll raises nothing on the page, and goes on once there is one', async (failure) => {
    const raised: unknown[] = [];
    const note = (e: unknown) => { raised.push(e); };
    process.on('unhandledRejection', note);
    try {
      let down = true;
      const s: CallServerState = { state: 'queued', position: 2 };
      const { c } = resumed(s, { more: (req) => (down && /\/status$/.test(req.path) ? failure : undefined) });
      await next(20_000);
      await new Promise((r) => setImmediate(r));
      expect(raised).toEqual([]);
      expect(c.state).toBe('queue_waiting');
      down = false;
      s.state = 'active';
      await next();
      expect(c.state).toBe('in_call');
    } finally {
      process.off('unhandledRejection', note);
    }
  });
});

describe('a device whose clock is wrong', () => {
  it.each([['slow', 5 * MINUTE], ['fast', -5 * MINUTE]])('five minutes %s: the call\'s time, its length and its rating are right', async (_name, off) => {
    const serverNow = () => NOW + off;
    const { m, c } = resumed({ state: 'active', startedAt: iso(serverNow() - 2 * MINUTE) }, { serverNow, lk: { present: ['op-a'] } });
    await settle();
    expect(m.q('[data-screen="voice"] [role="timer"]')!.textContent).toBe('2:00');
    m.click('[data-action="end"]');
    await settle();
    expect(c.endedDuration).toBe(120);
    expect(m.screenId()).toBe('rating');
  });

  it.each([['slow', 5 * MINUTE], ['fast', -5 * MINUTE]])('five minutes %s: the wait of a call picked up again too', async (_name, off) => {
    let lag = 0;
    const serverNow = () => NOW + off - lag;
    const { c } = resumed({ state: 'queued', position: 1 }, { serverNow, createdAt: serverNow() - 3 * MINUTE });
    await settle();
    expect((c as unknown as { queueStartedAt: number }).queueStartedAt).toBe(NOW - 3 * MINUTE);
    // Once: a later answer, slower on its way, does not move the clock on the screen.
    lag = 2_000;
    await next();
    expect((c as unknown as { queueStartedAt: number }).queueStartedAt).toBe(NOW - 3 * MINUTE);
  });

  it('a server that does not say its time: as before', async () => {
    const { m, c } = resumed({ state: 'active', startedAt: iso(NOW - 2 * MINUTE) }, { lk: { present: ['op-a'] } });
    await settle();
    expect(c.callStartedAt).toBe(NOW - 2 * MINUTE);
    expect(m.q('[data-screen="voice"] [role="timer"]')!.textContent).toBe('2:00');
  });
});

describe('the browser\'s microphone prompt, answered after the hang-up', () => {
  /** In the room with the prompt open; `allow()` answers it. */
  async function asking(init: Partial<FakeLiveKitControls> = {}, type: CallServerState['type'] = 'audio') {
    let allow!: () => void;
    const prompt = new Promise<void>((r) => { allow = r; });
    const p = resumed({ state: 'active', type }, { lk: { early: true, present: ['op-a'], prompt, ...init } });
    await settle();
    const room = p.m.lk!.room();
    expect(room.connected).toBe(true);
    return { ...p, room, lp: room.localParticipant, allow: async () => { allow(); await settle(); } };
  }
  const live = (m: Mounted) => (m.lk!.earlyTracks ?? []).filter((t) => !t.stopped);

  it.each(['audio', 'video'] as const)('%s: what it opened is closed, and nothing is asked for again', async (type) => {
    const { m, c, room, lp, allow } = await asking({}, type);
    m.click('[data-action="end"]');
    expect(room.disconnected).toBe(true);
    await allow();
    expect(live(m)).toEqual([]);
    expect(lp.micCalls).toEqual([]);
    expect(lp.camCalls).toEqual([]);
    expect(lp.published).toEqual([]);
    expect(c.micOn).toBe(false);
  });

  it('from the microphone screen\'s own retry: closed too', async () => {
    const { m, c, lp, allow } = await asking({ earlyDenials: 2 });
    // Refused twice (the early request, then the original one).
    expect(c.connectStatus).toBe('microphone_permission_denied');
    void c.retryMicrophone!();
    m.click('[data-action="end"]');
    await allow();
    expect(lp.micCalls).toEqual([true, true]);
    expect(m.lk!.earlyTracks).toHaveLength(1);
    expect(live(m)).toEqual([]);
  });

  it.each<[string, 'toggleCam' | 'toggleMic', 'setCameraEnabled' | 'setMicrophoneEnabled']>([
    ['camera', 'toggleCam', 'setCameraEnabled'], ['microphone', 'toggleMic', 'setMicrophoneEnabled'],
  ])('the %s button\'s answer, come after the hang-up, says nothing about the next screen', async (_name, press, call) => {
    for (const ok of [true, false]) {
      const { c, m } = resumed({ state: 'active' }, { lk: { present: ['op-a'] } });
      await settle();
      if (press === 'toggleMic') { c.toggleMic(); await settle(); }
      let answer!: () => void;
      m.lk!.room().localParticipant[call] = () => new Promise((yes, no) => { answer = ok ? () => yes(null) : () => no(new Error('late')); });
      c[press]();
      c.cancelCall();
      await settle();
      expect(c.state).toBe('online_available');
      answer();
      await settle();
      expect([c.error, c.cameraDenied, c.camOn, c.micOn]).toEqual([null, false, false, false]);
    }
  });

  it('answered during the call: the microphone is on, as before', async () => {
    const { m, c, lp, allow } = await asking();
    await allow();
    expect(lp.published).toEqual([{ kind: 'audio', source: 'microphone' }]);
    expect(live(m)).toHaveLength(1);
    expect(c.connectStatus).toBe('in_call');
  });
});

describe('the media client arrives late', () => {
  it('the call called off meanwhile never connects; the one after it does', async () => {
    const { m, c, s, waiting, arrive } = slow();
    await settle();
    expect(c.connectStatus).toBe('loading_media_client');
    c.cancelCall();
    await settle();
    expect(c.state).toBe('online_available');
    s.state = 'queued';
    c.startCall('voice');
    await settle();
    expect(c.callId).toBe('n1');
    s.state = 'active';
    await next();
    expect(c.connectStatus).toBe('loading_media_client');
    // One waits to connect (the others only had the client come early, and take no answer).
    expect(waiting.filter((cb) => cb.length)).toHaveLength(1);
    await arrive();
    expect(m.lk!.rooms).toHaveLength(1);
    expect(c.connectStatus).toBe('waiting_for_operator');
  });

  it('nothing connects while the next call is still in the line, nor once the call is over', async () => {
    const line = slow();
    await settle();
    line.c.cancelCall();
    await settle();
    line.s.state = 'queued';
    line.c.startCall('voice');
    await settle();
    await line.arrive();
    expect(line.m.lk!.rooms).toHaveLength(0);
    expect(line.c.state).toBe('queue_waiting');

    const over = slow();
    await settle();
    over.s.state = 'ended';
    await next();
    expect(over.c.state).toBe('ended');
    await over.arrive();
    expect(over.m.lk!.rooms).toHaveLength(0);
    expect(over.c.state).toBe('ended');
  });
});

describe('a call picked up again that cannot connect', () => {
  it.each<[string, Partial<FakeLiveKitControls>, string, string]>([
    ['the microphone refused', { micDenials: 1, present: ['op-a'] }, 'microphone_permission_denied', 'mic'],
    ['the room out of reach', { connectError: 'boom', present: ['op-a'] }, 'room_connect_failed', 'fail'],
  ])('%s: said without a ring behind it', async (_name, lk, status, screen) => {
    const { m, c } = resumed({ state: 'active' }, { lk });
    expect(ringing(m)).toBe(true);
    await settle();
    expect(c.connectStatus).toBe(status);
    expect(m.screenId()).toBe(screen);
    expect(ringing(m)).toBe(false);
    await next(20_000);
    expect(ringing(m)).toBe(false);
  });

  it('no media configured: the same', async () => {
    const { m, c } = resumed({ state: 'active' }, { more: (req) => (/\/join-token$/.test(req.path) ? { body: { token: null, connect: { supported: false, reason: 'livekit_url_missing' } } } : undefined) });
    await settle();
    expect(c.connectStatus).toBe('provider_client_not_configured');
    expect(ringing(m)).toBe(false);
  });

  it('the media client that does not come at all: the same', async () => {
    const { m, c, arrive } = slow();
    await settle();
    expect(ringing(m)).toBe(true);
    await arrive(false);
    expect(c.connectStatus).toBe('media_client_missing');
    expect(m.screenId()).toBe('fail');
    expect(ringing(m)).toBe(false);
  });

  it('still on its way, it rings until the operator is there', async () => {
    const { m } = resumed({ state: 'active' });
    await settle();
    expect(ringing(m)).toBe(true);
    m.lk!.room().emit('reconnecting');
    expect(ringing(m)).toBe(true);
    m.lk!.room().join('op-a');
    expect(ringing(m)).toBe(false);
  });
});

describe('the media drops around a transfer', () => {
  async function talking() {
    const s: CallServerState = { state: 'active', agent: 'A', name: 'Sara' };
    const p = resumed(s, { lk: { present: ['op-a'] } });
    await settle();
    expect(ringing(p.m)).toBe(false);
    return { ...p, s };
  }

  it('during it: the failure, and the hold stops', async () => {
    const { m, c, s } = await talking();
    Object.assign(s, { agent: 'B', name: 'Reza' });
    await next();
    expect(m.screenId()).toBe('transfer');
    expect(ringing(m)).toBe(true);
    m.lk!.room().emit('disconnected', 3);
    await settle();
    expect(c.connectStatus).toBe('media_disconnected');
    expect(m.screenId()).toBe('fail');
    expect(ringing(m)).toBe(false);
  });

  it('before it: no hold starts behind the failure', async () => {
    const { m, s } = await talking();
    m.lk!.room().emit('disconnected', 3);
    await settle();
    expect(m.screenId()).toBe('fail');
    Object.assign(s, { agent: 'B', name: 'Reza' });
    await next();
    expect(m.screenId()).toBe('fail');
    expect(ringing(m)).toBe(false);
  });
});
