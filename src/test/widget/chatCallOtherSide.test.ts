/**
 * What a visitor in a chat's call is told of the operator, in the SHIPPED
 * runtime.js (coreFeaturesHarness.ts) with a stand-in for the call engine:
 *
 *  - a muted microphone has a mark, a camera that is off shows the person
 *    silhouette, and an operator who left is said to have left; none of it
 *    rebuilds the call (its sound would drop);
 *  - the call closes when the server or its room ends it;
 *  - the browser asks before the page is left while a call is joined, and
 *    only then;
 *  - the time reads in the locale's digits.
 *
 * What the engine says of the room is tested on the SHIPPED runtime-call.js
 * in chatCallAttempts.test.ts.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { boot, click, flush, resetWindow, win, type Dict } from './coreFeaturesHarness';

type Locale = 'en' | 'fa' | 'tr';

beforeEach(() => {
  vi.useRealTimers();
  resetWindow();
  win.__gs_token = { get: () => 'tok', set() {}, onChange() { return () => {}; }, vc: '' };
});
// The page outlives a test's widget: a call still open would hold it.
let leave: (() => void) | null = null;
afterEach(() => { leave?.(); leave = null; vi.restoreAllMocks(); });

/** Does the browser ask before this page is left? */
const asks = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));

async function joined(channel: 'audio' | 'video', locale: Locale = 'en') {
  const on: Record<string, (payload: unknown) => void> = {};
  const invite = {
    id: 'sys-inv-1', role: 'system', sender_type: 'system', conversation_id: 'c1', text: '', body: '',
    time: new Date().toISOString(),
    metadata: { kind: 'call_invitation', invitation_id: 'inv-1', channel, status: 'pending', expires_at: new Date(Date.now() + 120_000).toISOString() },
  };
  const h = boot({
    config: { locale },
    hint: { tab: 'chat', conversationId: 'c1' },
    conversations: [{ id: 'c1' }],
    history: { c1: [invite] },
    api: (url) => (url.includes('/call-invitations/inv-1/join')
      ? { body: { call_id: 'call-1', call_type: channel, ws_url: 'wss://rt.test', token: 't' } } : undefined),
  });
  await flush(40);
  h.runtime.__test.setConnectionState('online');
  await flush(5);
  (win.__gs_call as Dict).engine = {
    connect: () => Promise.resolve(), disconnect() {}, on(event: string, fn: (payload: unknown) => void) { on[event] = fn; },
  };
  expect(asks(), 'an invitation alone holds nobody').toBe(false);
  click(h.q('[data-ci-action="join"][data-ci-id="inv-1"]'));
  await vi.waitFor(() => expect(h.q('[data-call-surface]')).toBeTruthy(), { timeout: 4000 });
  on.state('connected');
  await flush(5);
  leave = () => h.runtime.__test.callSurface({ phase: 'idle' });
  const text = (sel: string) => h.q(sel)?.textContent;
  return { h, on, status: () => text('[data-call-status]'), stage: () => text('[data-call-remote-msg]'), muted: () => !!h.q('[data-call-peer-muted] svg') };
}

const VOICE = { id: 'voice' };
const PICTURE = { id: 'picture' };
const HERE = { audio: VOICE, video: null, peer: 'in', muted: false, cameraOff: true };

describe('the operator, for a visitor in a chat\'s call', () => {
  it.each<[Locale, string, string, string]>([
    ['en', 'Voice call', 'Operator is muted', 'Operator left the call.'],
    ['fa', 'تماس صوتی', 'میکروفون اپراتور خاموش است', 'اپراتور تماس را ترک کرد.'],
    ['tr', 'Sesli arama', 'Operatör sessizde', 'Operatör aramadan ayrıldı.'],
  ])('%s: muted, back, gone and returned', async (locale, call, muted, left) => {
    const c = await joined('audio', locale);
    c.on.remote(HERE);
    expect([c.status(), c.muted()]).toEqual([call, false]);
    const sound = c.h.q('[data-call-remote-audio]');
    c.on.remote({ ...HERE, muted: true });
    expect([c.status(), c.muted()]).toEqual([muted, true]);
    c.on.remote(HERE);
    expect([c.status(), c.muted()]).toEqual([call, false]);
    c.on.remote({ audio: null, video: null, peer: 'left', muted: false, cameraOff: false });
    expect([c.status(), c.muted()]).toEqual([left, false]);
    c.on.remote(HERE);
    expect(c.status()).toBe(call);
    expect(c.h.q('[data-call-remote-audio]'), 'the sound\'s element is never rebuilt').toBe(sound);
  });

  it('a camera that is off shows the person silhouette, a wait and a leave the phone', async () => {
    const c = await joined('video');
    const orb = () => c.h.q('[data-call-orb]')!;
    const face = () => /--wy-person/.test(orb().innerHTML);
    const placeholder = () => !c.h.q('[data-call-remote-placeholder]')!.hasAttribute('hidden');
    c.on.remote({ audio: null, video: null, peer: 'none', muted: false, cameraOff: false });
    expect([placeholder(), face(), c.stage()]).toEqual([true, false, 'Waiting for the other side\u2026']);
    c.on.remote({ ...HERE, video: PICTURE, cameraOff: false });
    expect([placeholder(), c.status()]).toEqual([false, 'Video call']);
    const elements = () => [c.h.q('[data-call-remote-video]'), c.h.q('[data-call-remote-audio]')];
    const before = elements();
    c.on.remote({ ...HERE, muted: true });
    expect([placeholder(), face(), c.stage(), c.muted()]).toEqual([true, true, 'The operator\u2019s camera is off', true]);
    c.on.remote({ audio: null, video: null, peer: 'left', muted: false, cameraOff: false });
    expect([placeholder(), face(), c.stage(), c.status()]).toEqual([true, false, 'Operator left the call.', 'Operator left the call.']);
    c.on.remote({ ...HERE, video: PICTURE, cameraOff: false });
    expect(placeholder()).toBe(false);
    expect(elements()).toEqual(before);
    expect(elements().every((el, i) => el === before[i])).toBe(true);
  });

  it('a call kept as a card opens once when the operator leaves', async () => {
    const c = await joined('audio');
    const mini = () => c.h.q('[data-call-host]')!.classList.contains('is-mini');
    c.on.remote(HERE);
    click(c.h.q('[data-call-size]'));
    c.on.remote({ ...HERE, muted: true });
    expect(mini()).toBe(true);
    const gone = { audio: null, video: null, peer: 'left', muted: false, cameraOff: false };
    c.on.remote(gone);
    expect(mini()).toBe(false);
    click(c.h.q('[data-call-size]'));
    c.on.remote({ ...gone });
    expect(mini()).toBe(true);
  });

  it('reads the time in the locale\'s digits', async () => {
    const c = await joined('audio', 'fa');
    c.h.runtime.__test.callSurface({ connectedAt: Date.now() - 65_200 });
    expect(c.h.q('[data-call-timer]')!.textContent).toBe('۰۱:۰۵');
    c.on.state('disconnected');
    expect(c.h.q('.gs-call-terminal-label')!.textContent).toContain('۰۱:۰۵');
  });
});

describe('the end of a chat\'s call, and the page it lives in', () => {
  it('the server\'s end closes it, and another call\'s does not', async () => {
    const c = await joined('audio');
    const ended = (win.__gs_call as { ended(p: Dict): void }).ended;
    ended({ kind: 'call:ended', call_session_id: 'call-0' });
    expect(c.h.q('[data-call-surface]')).toBeTruthy();
    expect(asks()).toBe(true);
    ended({ kind: 'call:ended', call_session_id: 'call-1' });
    expect(c.h.q('[data-call-surface]')).toBeNull();
    expect(asks()).toBe(false);
  });

  it('a room that closes ends it, and the chat is back on its own', async () => {
    const c = await joined('video');
    c.on.remote({ audio: null, video: null, peer: 'left', muted: false, cameraOff: false });
    c.on.state('reconnecting');
    expect(asks()).toBe(true);
    c.on.state('disconnected');
    expect(asks(), 'nothing is lost by leaving now').toBe(false);
    expect(c.status()).toBe('Call ended');
    await vi.waitFor(() => expect(c.h.q('[data-call-surface]')).toBeNull(), { timeout: 6000 });
  });

  it('a call that could not connect keeps nobody on the page', async () => {
    const c = await joined('audio');
    c.on.state('failed');
    expect(asks()).toBe(false);
  });
});
