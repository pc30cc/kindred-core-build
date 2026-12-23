/**
 * Which way round the pictures of a video call are drawn in the chat widget
 * (the SHIPPED runtime.js, coreFeaturesHarness.ts): only the visitor's own
 * front camera is a mirror. The operator's picture is drawn as it was sent,
 * so what they hold up can be read (docs/CALLS_ARCHITECTURE.md, "Video
 * orientation"), and so is the visitor's back camera.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { boot, click, flush, resetWindow, win, type Dict } from './coreFeaturesHarness';

const INVITE = {
  id: 'sys-inv-1', role: 'system', sender_type: 'system', conversation_id: 'c1', text: '', body: '',
  time: new Date().toISOString(),
  metadata: { kind: 'call_invitation', invitation_id: 'inv-1', channel: 'video', status: 'pending', expires_at: new Date(Date.now() + 120_000).toISOString() },
};

beforeEach(() => {
  vi.useRealTimers();
  resetWindow();
  win.__gs_token = { get: () => 'tok', set() {}, onChange() { return () => {}; }, vc: '' };
});
afterEach(() => { vi.restoreAllMocks(); });

it('the operator is never mirrored; the visitor\'s own picture is, unless it is the back camera\'s', async () => {
  const on: Record<string, (payload: unknown) => void> = {};
  const h = boot({
    hint: { tab: 'chat', conversationId: 'c1' },
    conversations: [{ id: 'c1' }],
    history: { c1: [INVITE] },
    api: (url) => (url.includes('/call-invitations/inv-1/join')
      ? { body: { call_id: 'call-1', call_type: 'video', ws_url: 'wss://rt.test', token: 't' } } : undefined),
  });
  await flush(40);
  h.runtime.__test.setConnectionState('online');
  await flush(5);
  (win.__gs_call as Dict).engine = {
    connect: () => Promise.resolve(), disconnect() {}, on(event: string, fn: (payload: unknown) => void) { on[event] = fn; },
  };
  click(h.q('[data-ci-action="join"][data-ci-id="inv-1"]'));
  await vi.waitFor(() => expect(h.q('[data-call-remote-video]')).toBeTruthy(), { timeout: 4000 });

  on.state('connected');
  on.cameraEnabled(true);
  on.remote({ audio: null, video: { id: 'operator' } });
  on.local({ video: { id: 'front' } });
  await flush(5);
  const flip = (which: 'remote' | 'local') => h.q(`[data-call-${which}-video]`)!.style.transform;
  expect(flip('remote')).toBe('');
  expect(h.q('[data-call-remote-video]')!.hasAttribute('data-orientation-correction')).toBe(false);
  expect(flip('local')).toBe('scaleX(-1)');

  on.local({ video: { id: 'back' } });
  on.cameras({ cameras: [], facing: 'environment', canSwitch: true });
  await flush(5);
  expect(flip('local')).toBe('');
  expect(flip('remote')).toBe('');

  on.cameras({ cameras: [], facing: 'user', canSwitch: true });
  await flush(5);
  expect(flip('local')).toBe('scaleX(-1)');
});
