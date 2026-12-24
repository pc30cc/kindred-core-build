/**
 * The operator's side of a call offered from a chat (OperatorCallProvider),
 * with the two places it shows (the Inbox's call card and the floating
 * window) and the server faked:
 *  - the call is always on screen somewhere: docked in its own
 *    conversation's card, else in the window, whatever is opened meanwhile;
 *  - a hang-up is over in seconds even when the server does not answer;
 *  - signing out hangs up first, or takes the invitation back;
 *  - a call this side cannot join is ended for the visitor too;
 *  - a call is on once the visitor is in it, and over when they do not come;
 *  - a waiting invitation is followed wherever the operator is, over a
 *    reload too, and a cancel ends as the server says the invitation is;
 *  - a call this side was in is offered again after a reload, and the browser
 *    asks before the page is left during it.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';

const h = vi.hoisted(() => ({
  connect: vi.fn(async () => undefined as void),
  disconnect: vi.fn(async () => undefined as void),
  stopSending: vi.fn(),
  end: vi.fn(),
  token: vi.fn(),
  getInvitation: vi.fn(),
  cancel: vi.fn(),
  list: vi.fn(),
  toast: vi.fn(),
  user: { id: 'me' },
  attached: [] as HTMLElement[],
  /** The visitor is in the room. */
  visitorIn: true,
  /** This side's own connection. */
  state: 'connected',
  /** The call as the server has it. */
  callState: vi.fn(),
  /** What this side was last told to send. */
  sends: {} as { publishMic?: boolean; publishCamera?: boolean; onRemoteTrackSubscribed?: (track: { identity: string; kind: string; trackSid: string }) => void },
  micEnabled: true,
}));

vi.mock('@/hooks/useLiveKitCall', () => {
  const audioTrack = { sid: 'TR_a', attach: (el: HTMLElement) => { h.attached.push(el); }, detach: () => undefined };
  const live = {
    state: 'connected', error: null, localVideoTrack: null, micEnabled: true, cameraEnabled: false,
    remote: [{ participantSid: 'PA_v', identity: 'visitor:1', audioTrack, videoTrack: null }],
    canSwitchCamera: false, switchingCamera: false, videoQuality: 'auto', setVideoQuality: async () => undefined,
    toggleMic: async () => undefined, toggleCamera: async () => undefined, switchCamera: async () => null,
    connect: h.connect, disconnect: h.disconnect, stopSending: h.stopSending,
  };
  const { remote } = live;
  return { useLiveKitCall: (sends: typeof h.sends) => {
    h.sends = sends;
    return Object.assign(live, { remote: h.visitorIn ? remote : [], state: h.state, micEnabled: h.micEnabled });
  } };
});
const INVITATION = {
  id: 'inv-1', workspace_id: 'ws-1', conversation_id: 'conv-1', channel: 'audio', status: 'pending', created_by_user_id: 'me',
  expires_at: new Date(Date.now() + 300_000).toISOString(), call_session_id: null,
};
vi.mock('@/lib/call-invitations-api', () => ({
  callInvitationsApi: {
    create: async () => ({ invitation: INVITATION }),
    get: h.getInvitation,
    cancel: h.cancel,
    listForConversation: h.list,
  },
}));
vi.mock('@/lib/calls-api', () => ({ callsApi: { end: h.end, token: h.token, state: h.callState } }));
vi.mock('@/lib/workspace-calls-api', () => ({ fetchWorkspaceCallSettings: async () => ({ overrides: {} }) }));
vi.mock('@/hooks/useLocalMediaPreview', () => ({ useLocalMediaPreview: () => ({ stream: null, state: 'idle' }) }));
vi.mock('@/features/calls/callSound', () => ({ startRingback: () => undefined, stopRingback: () => undefined }));
vi.mock('@/features/auth/AuthContext', () => ({ useAuth: () => ({ user: h.user }) }));
vi.mock('@/hooks/use-toast', () => ({ toast: h.toast, useToast: () => ({ toasts: [] }) }));
vi.mock('@/i18n', () => ({ useTranslation: () => ({ t: (key: string) => key, language: 'en' }) }));
vi.mock('@/hooks/useWorkspace', () => ({ useWorkspacePath: () => (path: string) => path }));
vi.mock('@/themes/usePanelTheme', () => ({ usePanelTheme: () => ({ theme: 'default' }) }));
vi.mock('@/hooks/useEntitlements', () => ({
  usePlanAccess: () => ({ status: 'ready', module: () => true, channel: () => true, limit: () => -1 }),
}));
vi.mock('@/lib/entitlements-api', () => ({ fetchLimitUsage: async () => ({ usage: {} }) }));

import { OperatorCallProvider, useOperatorCall, type OperatorCallContextValue } from '@/features/calls/OperatorCallContext';
// Loaded here: the offer comes in its own chunk.
import '@/features/calls/ReturnToChatCall';
import { FloatingOperatorCallWindow } from '@/features/calls/FloatingOperatorCallWindow';
import { SidebarCallCard } from '@/components/inbox/SidebarCallCard';
import { runBeforeSignOut } from '@/features/auth/beforeSignOut';
import { emitInvitationChanged } from '@/lib/call-invitations-events';

const SUMMARY = { ended_by: 'operator', end_reason: 'operator_ended', duration_seconds: 5, ended_at: '2026-12-01T00:00:00Z' };
let api: OperatorCallContextValue;
let path = '';
function Probe() {
  api = useOperatorCall();
  const location = useLocation();
  path = location.pathname + location.search;
  return null;
}

/** The Inbox with `open` on screen; null: its details panel is closed. */
function Panel({ open }: { open: string | null }) {
  return (
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/acme/inbox']}>
        <OperatorCallProvider>
          <Probe />
          {open && <SidebarCallCard workspaceId="ws-1" conversationId={open} contactName="Sara" />}
          <Routes><Route path="/:slug/*" element={<FloatingOperatorCallWindow />} /></Routes>
        </OperatorCallProvider>
      </MemoryRouter>
    </QueryClientProvider>
  );
}
// Accessible names take their time to find on a busy machine.
vi.setConfig({ testTimeout: 40_000, hookTimeout: 40_000 });
const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
const JOINED = { ...INVITATION, status: 'joined', call_session_id: 'call-1' };
const answer = (over: Record<string, unknown>) => ({ invitation: { ...INVITATION, ...over } });
const settle = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

/** An invitation sent from conv-1. */
async function invited() {
  const view = render(<Panel open="conv-1" />);
  await act(async () => {
    await api.sendInvite({ workspaceId: 'ws-1', conversationId: 'conv-1', contactName: 'Sara', channel: 'audio', ttlSeconds: 60 });
  });
  return view;
}
/** ... that the visitor accepts. */
async function joined() {
  const view = await invited();
  await act(async () => {
    emitInvitationChanged({ workspace_id: 'ws-1', conversation_id: 'conv-1', invitation_id: 'inv-1', status: 'joined', channel: 'audio' });
  });
  await settle();
  return view;
}
const floating = () => screen.queryByRole('dialog');
const muteButtons = () => screen.queryAllByRole('button', { name: 'Mute microphone' });
/** The element the visitor's sound was last given to is still on the page. */
const heard = () => h.attached.length > 0 && h.attached[h.attached.length - 1].isConnected;

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(async () => undefined);
  h.attached = [];
  h.visitorIn = true;
  h.state = 'connected';
  h.micEnabled = true;
  h.callState.mockReset().mockResolvedValue({ session: { id: 'call-1', state: 'active' } });
  h.connect.mockReset().mockResolvedValue(undefined);
  h.disconnect.mockReset().mockResolvedValue(undefined);
  h.stopSending.mockReset();
  h.end.mockReset().mockResolvedValue(SUMMARY);
  h.token.mockReset().mockResolvedValue({ ws_url: 'wss://lk.test', token: 'tok', turn: { urls: [] }, ice_policy: 'all' });
  h.getInvitation.mockReset().mockResolvedValue({ invitation: JOINED });
  h.cancel.mockReset().mockResolvedValue(answer({ status: 'cancelled' }));
  h.list.mockReset().mockResolvedValue({ invitations: [] });
  h.toast.mockReset();
  h.user = { id: 'me' };
  window.sessionStorage.clear();
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); });

describe('a docked call and what is opened meanwhile', () => {
  it('is in its own conversation\'s card, once', async () => {
    await joined();
    expect(api.surface.phase).toBe('connected');
    expect(floating()).toBeNull();
    expect(muteButtons()).toHaveLength(1);
    expect(heard()).toBe(true);
  });

  it.each([['another conversation', 'conv-2'], ['no details panel', null]] as const)('goes on in the window with %s', async (_what, open) => {
    const view = await joined();
    view.rerender(<Panel open={open} />);
    expect(floating()).not.toBeNull();
    expect(muteButtons()).toHaveLength(1);
    expect(heard()).toBe(true);
    // Back in its conversation it is docked again.
    view.rerender(<Panel open="conv-1" />);
    expect(floating()).toBeNull();
    expect(muteButtons()).toHaveLength(1);
    expect(heard()).toBe(true);
  });

  it('the window\'s way back opens the call\'s conversation', async () => {
    const view = await joined();
    view.rerender(<Panel open="conv-2" />);
    fireEvent.click(screen.getByRole('button', { name: 'Return to inbox' }));
    expect(path).toBe('/acme/inbox?c=conv-1');
  });
});

describe('a hang-up', () => {
  it('sends nothing more at once, and is over although the server does not answer', async () => {
    await joined();
    h.end.mockReturnValue(new Promise(() => {}));
    await act(async () => { void api.hangup(); void api.hangup(); });
    expect(h.end).toHaveBeenCalledTimes(1);
    expect(h.end).toHaveBeenCalledWith('call-1', 'operator_ended');
    expect(h.stopSending).toHaveBeenCalledTimes(1);
    await settle(3_000);
    expect(h.disconnect).toHaveBeenCalledWith('explicit_hangup', expect.objectContaining({ activeCallSessionId: 'call-1' }));
    expect(api.surface.phase).toBe('idle');
  });

  it('tells the server first when it answers', async () => {
    await joined();
    let left: number | null = null;
    h.disconnect.mockImplementation(async () => { left = h.end.mock.calls.length; });
    await act(async () => { await api.hangup(); });
    expect(left).toBe(1);
    expect(api.surface.phase).toBe('idle');
    expect(api.lastEnded?.duration_seconds).toBe(5);
  });

  it('while the call is still being looked up ends it once it is known', async () => {
    let found: (v: unknown) => void = () => {};
    h.getInvitation.mockReturnValue(new Promise((r) => { found = r; }));
    await joined();
    expect(api.surface.phase).toBe('connecting');
    await act(async () => { await api.hangup(); });
    expect(h.end).not.toHaveBeenCalled();
    await act(async () => { found({ invitation: { ...INVITATION, status: 'joined', call_session_id: 'call-1' } }); });
    expect(h.end).toHaveBeenCalledWith('call-1', 'operator_ended');
    expect(h.token).not.toHaveBeenCalled();
    expect(h.connect).not.toHaveBeenCalled();
  });
});

describe('signing out during the call', () => {
  it('hangs up first, while the session still may; nothing is ended once it is over', async () => {
    await joined();
    await act(async () => { await runBeforeSignOut(); });
    expect(h.end.mock.calls).toEqual([['call-1', 'operator_ended']]);
    expect(api.surface.phase).toBe('idle');
    await act(async () => { await runBeforeSignOut(); });
    expect(h.end).toHaveBeenCalledTimes(1);
  });

  it('a call still being joined: the sign-out waits for its end', async () => {
    h.token.mockReturnValue(new Promise(() => {}));
    let ended: (v: unknown) => void = () => {};
    h.end.mockReturnValue(new Promise((r) => { ended = r; }));
    await joined();
    expect(api.surface.phase).toBe('connecting');
    const out = vi.fn();
    await act(async () => { void runBeforeSignOut().then(out); });
    expect(h.end.mock.calls).toEqual([['call-1', 'operator_ended']]);
    expect(out).not.toHaveBeenCalled();
    await act(async () => { ended(SUMMARY); });
    expect(out).toHaveBeenCalledTimes(1);
  });

  it('a call still being looked up: ended once it is known, before the sign-out', async () => {
    let found: (v: unknown) => void = () => {};
    h.getInvitation.mockReturnValue(new Promise((r) => { found = r; }));
    await joined();
    let endedBefore: number | null = null;
    await act(async () => { void runBeforeSignOut().then(() => { endedBefore = h.end.mock.calls.length; }); });
    expect(endedBefore).toBeNull();
    await act(async () => { found({ invitation: JOINED }); });
    expect(h.end.mock.calls).toEqual([['call-1', 'operator_ended']]);
    expect(endedBefore).toBe(1);
  });

  it('an invitation the visitor has not answered is taken back', async () => {
    await invited();
    await act(async () => { await runBeforeSignOut(); });
    expect(h.cancel.mock.calls).toEqual([['inv-1']]);
    expect(h.end).not.toHaveBeenCalled();
  });
});

describe('a call this side cannot join', () => {
  it.each(['the token', 'the connection'] as const)('%s fails: it is ended for the visitor too', async (what) => {
    const refused = new Error('Permission denied');
    if (what === 'the token') h.token.mockRejectedValue(refused); else h.connect.mockRejectedValue(refused);
    await joined();
    expect(api.surface).toMatchObject({ phase: 'terminal', terminalStatus: 'failed', errorMessage: 'Permission denied' });
    expect(h.end).toHaveBeenCalledTimes(1);
    expect(h.end).toHaveBeenCalledWith('call-1', 'failed');
  });

  it('a microphone the browser does not find or may not use is named by a code, not by its English words', async () => {
    h.connect.mockRejectedValue(new DOMException('Requested device not found', 'NotFoundError'));
    await joined();
    expect(api.surface).toMatchObject({ phase: 'terminal', errorMessage: 'device_missing' });
  });

  it('nothing to end when no call was found', async () => {
    h.getInvitation.mockResolvedValue({ invitation: { ...INVITATION, status: 'joined' } });
    await joined();
    expect(api.surface.terminalStatus).toBe('failed');
    expect(h.end).not.toHaveBeenCalled();
  });
});

describe('a visitor who accepted and is not in the call', () => {
  const card = () => screen.getByRole('region').getAttribute('aria-label');

  it('is waited for, not shown as on the line, in the card and in the window', async () => {
    h.visitorIn = false;
    const view = await joined();
    expect(api.waitingForVisitor).toBe(true);
    expect(card()).toBe('Waiting for visitor — audio');
    view.rerender(<Panel open={null} />);
    expect(floating()!.textContent).toContain('Waiting for visitor to join');
    expect(floating()!.textContent).not.toContain('Live');

    await settle(44_000);
    h.visitorIn = true;
    view.rerender(<Panel open="conv-1" />);
    await settle();
    expect(api.waitingForVisitor).toBe(false);
    expect(card()).not.toContain('Waiting');
    await settle(60_000);
    expect(api.surface.phase).toBe('connected');
    expect(h.end).not.toHaveBeenCalled();
  });

  it('does not come: the call ends for the server too, with no time on it', async () => {
    h.visitorIn = false;
    await joined();
    await settle(45_000);
    expect(api.surface).toMatchObject({ phase: 'terminal', terminalStatus: 'connect_failed_remote' });
    expect(api.lastEnded).toMatchObject({ reason: 'visitor_connect_failed', duration_seconds: 0 });
    expect(h.end).toHaveBeenCalledTimes(1);
    expect(h.end).toHaveBeenCalledWith('call-1', 'system_ended');
    expect(h.disconnect).toHaveBeenCalledWith('visitor_left', expect.objectContaining({ activeCallSessionId: 'call-1' }));
    await settle(4_000);
    expect(api.surface.phase).toBe('idle');
  });

  it('is not given up on while this side is getting back into the room', async () => {
    h.visitorIn = false;
    const view = await joined();
    await settle(40_000);
    h.state = 'reconnecting';
    view.rerender(<Panel open="conv-1" />);
    await settle(20_000);
    expect(api.surface.phase).toBe('connected');
    // Back in the room, where the visitor is by now.
    h.state = 'connected';
    h.visitorIn = true;
    view.rerender(<Panel open="conv-1" />);
    await settle(60_000);
    expect(api.surface.phase).toBe('connected');
    expect(h.end).not.toHaveBeenCalled();
  });

  it('a hang-up meanwhile is the operator\'s', async () => {
    h.visitorIn = false;
    await joined();
    await act(async () => { await api.hangup(); });
    await settle(60_000);
    expect(h.end.mock.calls).toEqual([['call-1', 'operator_ended']]);
  });
});

describe('a waiting invitation, away from its conversation', () => {
  it('the visitor joins: this side joins too, with no realtime event', async () => {
    h.getInvitation.mockResolvedValue(answer({}));
    const view = await invited();
    view.rerender(<Panel open={null} />);
    await settle(9_000);
    expect(api.surface.phase).toBe('waiting');
    h.getInvitation.mockResolvedValue({ invitation: JOINED });
    await settle(4_000);
    expect(api.surface.phase).toBe('connected');
    expect(h.connect).toHaveBeenCalledTimes(1);
  });

  it.each(['declined', 'expired', 'cancelled'] as const)('%s: the wait is over, and says so', async (status) => {
    h.getInvitation.mockResolvedValue(answer({ status }));
    const view = await invited();
    view.rerender(<Panel open={null} />);
    await settle(4_000);
    expect(api.surface).toMatchObject({ phase: 'terminal', terminalStatus: status });
    expect(screen.getByRole('status').textContent).not.toBe('');
    await settle(4_000);
    expect(api.surface.phase).toBe('idle');
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('a failed read is tried again; a deleted invitation ends the wait', async () => {
    h.getInvitation.mockRejectedValueOnce(new Error('network'));
    await invited();
    await settle(4_000);
    expect(api.surface.phase).toBe('waiting');
    h.getInvitation.mockRejectedValueOnce(Object.assign(new Error('not_found'), { status: 404 }));
    await settle(4_000);
    expect(api.surface).toMatchObject({ phase: 'terminal', terminalStatus: 'cancelled' });
  });

  it('is on screen with its Cancel and the way back', async () => {
    h.getInvitation.mockResolvedValue(answer({}));
    const view = await invited();
    expect(screen.queryByRole('button', { name: 'Return to inbox' })).toBeNull();
    view.rerender(<Panel open="conv-2" />);
    fireEvent.click(screen.getByRole('button', { name: 'Return to inbox' }));
    expect(path).toBe('/acme/inbox?c=conv-1');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Cancel invitation' })); });
    expect(h.cancel).toHaveBeenCalledWith('inv-1');
    expect(api.surface).toMatchObject({ phase: 'terminal', terminalStatus: 'cancelled' });
  });

  it('has its Cancel while the call was put in the window', async () => {
    h.getInvitation.mockResolvedValue(answer({}));
    await invited();
    act(() => { api.setFloatingMode('minimized'); });
    expect(screen.getByRole('button', { name: 'Cancel invitation' })).toBeTruthy();
  });

  it('a join that did not go through leaves this side waiting', async () => {
    h.getInvitation.mockResolvedValue(answer({}));
    await joined();
    expect(api.surface).toMatchObject({ phase: 'waiting', terminalStatus: null });
    h.getInvitation.mockResolvedValue({ invitation: JOINED });
    await settle(4_000);
    expect(api.surface.phase).toBe('connected');
  });
});

describe('an accepted invitation that could not be read at once', () => {
  it('is read again and joined: the visitor is not left alone', async () => {
    h.getInvitation.mockRejectedValueOnce(new Error('network'));
    await joined();
    expect(api.surface).toMatchObject({ phase: 'waiting', terminalStatus: null });
    await settle(4_000);
    expect(api.surface.phase).toBe('connected');
    expect(h.connect).toHaveBeenCalledTimes(1);
  });
});

describe('cancelling an invitation', () => {
  it('the visitor has just joined: the call goes on', async () => {
    h.cancel.mockResolvedValue({ invitation: JOINED });
    await invited();
    await act(async () => { await api.cancelInvite(); });
    await settle();
    expect(api.surface).toMatchObject({ phase: 'connected', terminalStatus: null });
    expect(h.connect).toHaveBeenCalledTimes(1);
  });

  it('ends as the server says it is', async () => {
    h.cancel.mockResolvedValue(answer({ status: 'declined' }));
    await invited();
    await act(async () => { await api.cancelInvite(); });
    expect(api.surface).toMatchObject({ phase: 'terminal', terminalStatus: 'declined' });
  });

  it('a pending one this tab did not send is cancelled from the card', async () => {
    h.list.mockResolvedValue({ invitations: [{ ...INVITATION, id: 'inv-9', created_by_user_id: 'colleague' }] });
    render(<Panel open="conv-1" />);
    await settle();
    expect(api.surface.phase).toBe('idle');
    h.cancel.mockResolvedValue(answer({ id: 'inv-9', status: 'cancelled' }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Cancel invitation' })); });
    expect(h.cancel).toHaveBeenCalledWith('inv-9');
    expect(api.latestForConversation('conv-1')?.status).toBe('cancelled');
    expect(api.surface.phase).toBe('idle');
  });

  it('a refusal is said in the panel\'s language', async () => {
    h.cancel.mockRejectedValue(new Error('update_failed'));
    await invited();
    await act(async () => { await api.cancelInvite(); });
    expect(h.toast).toHaveBeenCalledWith(expect.objectContaining({ title: 'inbox.callInvite.cancelFailed' }));
    expect(api.surface.phase).toBe('waiting');
  });
});

describe('a reload while waiting', () => {
  /** The page as it comes back: another provider, the same tab. */
  const reload = async () => { cleanup(); render(<Panel open={null} />); await settle(); };

  it('goes on waiting, then joins the visitor', async () => {
    await invited();
    h.getInvitation.mockResolvedValue(answer({}));
    await reload();
    expect(api.surface).toMatchObject({ phase: 'waiting', conversationId: 'conv-1', contactName: 'Sara', workspaceId: 'ws-1' });
    h.getInvitation.mockResolvedValue({ invitation: JOINED });
    await settle(4_000);
    expect(api.surface.phase).toBe('connected');
  });

  it('joins the visitor who accepted meanwhile', async () => {
    await invited();
    await reload();
    expect(api.surface.phase).toBe('connected');
  });

  it.each([
    ['ended', () => { h.getInvitation.mockResolvedValue(answer({ status: 'declined' })); }],
    ['of long ago', () => { h.getInvitation.mockResolvedValue(answer({ status: 'joined', call_session_id: 'call-1', expires_at: new Date(Date.now() - 1000).toISOString() })); }],
    ['of someone else signed in here before', () => { h.user = { id: 'other' }; }],
  ] as const)('an invitation %s comes back as nothing, for good', async (_what, given) => {
    await invited();
    given();
    await reload();
    expect(api.surface.phase).toBe('idle');
    expect(window.sessionStorage).toHaveLength(0);
  });

});

describe('a reload during the call', () => {
  const reload = async () => { cleanup(); render(<Panel open={null} />); await settle(); await settle(); };
  const back = () => screen.queryByRole('button', { name: 'callCenter.desk.returnToCall' });
  const leaves = () => {
    const e = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(e);
    return !e.defaultPrevented;
  };

  it('the browser asks first, while the call is on only', async () => {
    await invited();
    expect(leaves()).toBe(true);
    await act(async () => { emitInvitationChanged({ workspace_id: 'ws-1', conversation_id: 'conv-1', invitation_id: 'inv-1', status: 'joined', channel: 'audio' }); });
    await settle();
    expect(leaves()).toBe(false);
    await act(async () => { await api.hangup(); });
    expect(leaves()).toBe(true);
  });

  it('is offered on the page as it comes back, and entered by a click: what was muted stays muted', async () => {
    h.micEnabled = false;
    await joined();
    await reload();
    expect(api.surface.phase).toBe('idle');
    expect(screen.getByText('Sara')).toBeTruthy();
    h.connect.mockClear();
    await act(async () => { fireEvent.click(back()!); });
    await settle();
    expect(api.surface).toMatchObject({ phase: 'connected', conversationId: 'conv-1', contactName: 'Sara', workspaceId: 'ws-1' });
    expect(h.connect).toHaveBeenCalledTimes(1);
    expect(h.sends.publishMic).toBe(false);
    expect(back()).toBeNull();
    // Another reload offers it again.
    await reload();
    expect(back()).not.toBeNull();
  });

  it('its time goes on from when the server had it connected, on this computer\'s clock', async () => {
    await joined();
    const at = (ms: number) => new Date(Date.now() + ms).toISOString();
    // A server whose clock is 10 minutes ahead; 30 s into the call.
    h.callState.mockImplementation(async () => ({
      session: { id: 'call-1', state: 'active', connected_at: at(600_000 - 30_000) }, server_time: at(600_000),
    }));
    h.end.mockReturnValue(new Promise(() => {}));
    await reload();
    await act(async () => { fireEvent.click(back()!); });
    await settle(3_000);
    act(() => h.sends.onRemoteTrackSubscribed!({ identity: 'visitor:1', kind: 'audio', trackSid: 'TR_a' }));
    // The visitor leaves: the closing card has the whole call's time.
    h.visitorIn = false;
    await act(async () => { api.setFloatingMode('minimized'); });
    await settle();
    expect(api.surface).toMatchObject({ phase: 'terminal', terminalStatus: 'remote_ended' });
    expect(api.lastEnded?.duration_seconds).toBeGreaterThanOrEqual(33);
    expect(api.lastEnded?.duration_seconds).toBeLessThan(40);
  });

  it('goes away once the call is over, or is put away, for good', async () => {
    await joined();
    await reload();
    expect(back()).not.toBeNull();
    h.callState.mockResolvedValue({ session: { id: 'call-1', state: 'ended' } });
    await settle(5_000);
    expect(back()).toBeNull();
    h.callState.mockResolvedValue({ session: { id: 'call-1', state: 'active' } });
    await reload();
    expect(back()).toBeNull();

    await joined();
    await reload();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'inbox.callSurface.close' })); });
    await reload();
    expect(back()).toBeNull();
  });

  it('is not offered after a hang-up, nor to someone else signed in here', async () => {
    await joined();
    await act(async () => { await api.hangup(); });
    await reload();
    expect(back()).toBeNull();
    await joined();
    h.user = { id: 'other' };
    await reload();
    expect(back()).toBeNull();
  });
});

describe('the end of a call', () => {
  it.each([['visitor', 'endedByVisitor'], ['operator', 'endedByOperator'], ['system', 'endedRemote']] as const)('by the %s is said in the panel\'s language', async (by, key) => {
    h.end.mockResolvedValue({ ...SUMMARY, ended_by: by });
    await joined();
    await act(async () => { await api.hangup(); });
    expect(h.toast).toHaveBeenCalledWith({ title: `inbox.callSurface.${key}`, description: '00:05' });
  });
});
