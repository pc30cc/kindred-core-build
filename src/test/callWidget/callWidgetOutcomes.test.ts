/**
 * How a call ends, and how it holds, for the visitor.
 *
 *  - A call nobody answered (missed in the line, or turned away) says that no
 *    operator is free and offers a callback; only a call the visitor was in
 *    asks for a rating. (The server takes no rating for the other either:
 *    src/test/calls/callStateGuards.test.ts.)
 *  - A join token that did not come is asked for again with the polling.
 *  - A room that closes asks the server first: a call the operator ended goes
 *    to its rating, never past a failure screen on the way.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  callRoutes, closeCallWidgets, fakeApi, mountCallWidget, settle,
  type ApiAnswer, type ApiRequest, type CallServerState, type Engine, type FakeLiveKitControls,
} from './mountCallWidget';

const NOW = Date.parse('2026-10-22T07:30:00Z');
/** LiveKit's DisconnectReason for a room the server deleted. */
const ROOM_DELETED = 5;

beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] }); });
afterEach(() => { closeCallWidgets(); vi.useRealTimers(); });

type Server = CallServerState & { endReason?: string };
/** A page that comes back to call `c1`, answered by `s`. */
function call(s: Server, more?: (req: ApiRequest) => ApiAnswer | Promise<ApiAnswer> | undefined, liveKit: true | Partial<FakeLiveKitControls> = true) {
  const routes = callRoutes(s, more);
  const api = fakeApi(async (req) => {
    const a = await routes(req);
    if (s.endReason && a && typeof a === 'object' && /\/status$/.test(req.path)) Object.assign((a.body as { call: object }).call, { end_reason: s.endReason });
    return a as ApiAnswer;
  });
  const m = mountCallWidget({
    locale: 'en', now: NOW, liveKit, fetch: api.fetch,
    bootstrap: {
      queue_experience: { ringback_enabled: true },
      active_call: { call_id: 'c1', state: s.state, session: 'S1', call_type: 'audio', created_at: new Date(NOW - 60_000).toISOString(), queue_position: s.position ?? null },
    },
  });
  m.loadLinks();
  return { m, api, c: m.ctrl as unknown as Engine, posts: (tail: string) => api.requests.filter((r) => r.method === 'POST' && r.path.endsWith(tail)) };
}
const next = async (ms = 5_000) => { await vi.advanceTimersByTimeAsync(ms); await settle(); };

describe('a call nobody answered', () => {
  it.each([['missed', 'system_ended', null], ['cancelled', 'operator_ended', null], ['failed', 'system_ended', 0], ['ended', 'operator_ended', 0]])('%s in the line: no operator is free, with a callback to ask for; nothing to rate', async (state, endReason, seconds) => {
    const s: Server = { state: 'queued', position: 1, seconds };
    const { m, c } = call(s);
    await settle();
    expect(c.state).toBe('queue_waiting');
    Object.assign(s, { state, endReason });
    await next();
    expect(c.state).toBe('error');
    expect(m.screenId()).toBe('error');
    expect(c.error).toBe(c.t('no_operator_now'));
    expect(c.endedCallId).toBeNull();
    expect(c.callId).toBeNull();
    expect(m.context().audio.isActive()).toBe(false);
    m.click('[data-screen="error"] [data-action="callback"]');
    expect(c.state).toBe('callback_form');
    expect(c.error).toBeNull();
  });

  it('missed after the ring, before anyone was there: the same', async () => {
    const s: Server = { state: 'ringing' };
    const { c } = call(s);
    await settle();
    expect(c.state).toBe('in_call');
    Object.assign(s, { state: 'missed', endReason: 'system_ended' });
    await next();
    expect(c.state).toBe('error');
    expect(c.error).toBe(c.t('no_operator_now'));
  });

  it('called off by the visitor in another tab: home, and nothing to explain', async () => {
    const s: Server = { state: 'queued', position: 1 };
    const { c } = call(s);
    await settle();
    Object.assign(s, { state: 'cancelled', endReason: 'visitor_ended' });
    await next();
    expect(c.state).toBe('online_available');
    expect(c.error).toBeNull();
    expect(c.endedCallId).toBeNull();
  });

  it('over between two polls, but the visitor was in it on another page: its rating', async () => {
    const s: Server = { state: 'queued', position: 1 };
    const { m, c } = call(s);
    await settle();
    Object.assign(s, { state: 'ended', endReason: 'operator_ended', seconds: 40 });
    await next();
    expect(c.state).toBe('ended');
    expect(m.screenId()).toBe('rating');
  });

  it('a call the visitor was in still asks for its rating', async () => {
    const s: Server = { state: 'active', startedAt: new Date(NOW - 30_000).toISOString() };
    const { m, c } = call(s);
    await settle();
    m.lk!.room().join('operator:1');
    s.state = 'ended';
    await next();
    expect(c.state).toBe('ended');
    expect(m.screenId()).toBe('rating');
    expect(c.endedDuration).toBe(30);
    // The room is left too: no microphone stays open behind the rating.
    expect(m.lk!.room().disconnected).toBe(true);
  });
});

describe('a join token that did not come', () => {
  it.each<[string, ApiAnswer]>([['a dropped connection', 'network'], ['a page that is not JSON', 'html'], ['a server error', { status: 500, body: { error: 'x' } }]])('%s: asked again with each poll, then the room', async (_name, failure) => {
    let down = true;
    const { m, c, posts } = call({ state: 'active' }, (req) => (down && /\/join-token$/.test(req.path) ? failure : undefined));
    await settle();
    expect(c.connectStatus).toBe('pending');
    expect(m.screenId()).toBe('joining');
    const asked = posts('/join-token').length;
    await next();
    expect(posts('/join-token')).toHaveLength(asked + 1);
    expect(m.lk!.rooms).toHaveLength(0);
    down = false;
    await next();
    expect(posts('/join-token')).toHaveLength(asked + 2);
    expect(m.lk!.rooms).toHaveLength(1);
    expect(c.connectStatus).toBe('waiting_for_operator');
    // In the room: nothing more is asked.
    await next(20_000);
    expect(posts('/join-token')).toHaveLength(asked + 2);
  });

  it('one still on its way is not asked for twice', async () => {
    const { posts } = call({ state: 'active' }, (req) => (/\/join-token$/.test(req.path) ? new Promise<ApiAnswer>(() => {}) : undefined));
    await next(20_000);
    expect(posts('/join-token')).toHaveLength(1);
  });
});

describe('the room closes', () => {
  /** In the call with the operator. */
  async function talking(s: Server, more?: Parameters<typeof call>[1]) {
    const p = call(s, more);
    await settle();
    p.m.lk!.room().join('operator:1');
    const seen: Array<string | null> = [];
    const render = p.c.render.bind(p.c);
    p.c.render = () => { render(); seen.push(p.m.screenId()); };
    return { ...p, seen };
  }

  it('the operator hung up: its rating, and no failure on the way', async () => {
    const s: Server = { state: 'active', startedAt: new Date(NOW - 30_000).toISOString() };
    const { m, c, seen } = await talking(s);
    s.state = 'ended';
    m.lk!.room().emit('disconnected', ROOM_DELETED);
    await settle();
    expect(c.state).toBe('ended');
    expect(m.screenId()).toBe('rating');
    expect(seen).not.toContain('fail');
  });

  it('the call still on: the failure screen, once the server has said so', async () => {
    const { m, c } = await talking({ state: 'active' });
    m.lk!.room().emit('disconnected', 3);
    await settle();
    expect(c.connectStatus).toBe('media_disconnected');
    expect(m.screenId()).toBe('fail');
  });

  it.each<[string, () => ApiAnswer | Promise<ApiAnswer>]>([['no answer within two seconds', () => new Promise<ApiAnswer>(() => {})], ['a poll that fails', () => 'network']])('%s: the failure screen all the same', async (_name, answer) => {
    let down = false;
    const { m, c } = await talking({ state: 'active' }, (req) => (down && /\/status$/.test(req.path) ? answer() : undefined));
    down = true;
    m.lk!.room().emit('disconnected', 3);
    await next(2_000);
    expect(c.connectStatus).toBe('media_disconnected');
    expect(m.screenId()).toBe('fail');
  });

  it.each([
    ['boom', 'room_connect_failed', 'err_try_again'], ['connection refused', 'room_connect_failed', 'err_media_unreachable'],
    ['v1 RTC path not found', 'rtc_v1_unsupported', 'err_media_rtc_v1'], ['token is expired', 'token_expired', null],
  ])('it could not be entered at all (%s): why, and not that it closed', async (connectError, status, sentence) => {
    const { m, c } = call({ state: 'active' }, undefined, { connectError });
    await settle();
    await next(2_000);
    expect(c.connectStatus).toBe(status);
    expect(c.error).toBe(sentence && c.t(sentence));
    expect(m.screenId()).toBe('fail');
  });

  it('an expired token keeps its own words', async () => {
    const { m, c } = await talking({ state: 'active' });
    m.lk!.room().emit('disconnected', 'token expired');
    await settle();
    expect(c.connectStatus).toBe('token_expired');
  });
});
