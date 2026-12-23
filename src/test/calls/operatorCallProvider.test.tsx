/**
 * The operator's side of a call offered from a chat (OperatorCallProvider),
 * with the two places it shows (the Inbox's call card and the floating
 * window) and the server faked:
 *  - the call is always on screen somewhere: docked in its own
 *    conversation's card, else in the window, whatever is opened meanwhile;
 *  - a hang-up is over in seconds even when the server does not answer;
 *  - a call this side cannot join is ended for the visitor too.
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
  attached: [] as HTMLElement[],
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
  return { useLiveKitCall: () => live };
});
const INVITATION = {
  id: 'inv-1', workspace_id: 'ws-1', conversation_id: 'conv-1', channel: 'audio', status: 'pending',
  expires_at: new Date(Date.now() + 300_000).toISOString(), call_session_id: null,
};
vi.mock('@/lib/call-invitations-api', () => ({
  callInvitationsApi: {
    create: async () => ({ invitation: INVITATION }),
    get: h.getInvitation,
    listForConversation: async () => ({ invitations: [] }),
  },
}));
vi.mock('@/lib/calls-api', () => ({ callsApi: { end: h.end, token: h.token } }));
vi.mock('@/lib/workspace-calls-api', () => ({ fetchWorkspaceCallSettings: async () => ({ overrides: {} }) }));
vi.mock('@/hooks/useLocalMediaPreview', () => ({ useLocalMediaPreview: () => ({ stream: null, state: 'idle' }) }));
vi.mock('@/features/calls/callSound', () => ({ startRingback: () => undefined, stopRingback: () => undefined }));
vi.mock('@/hooks/use-toast', () => ({ toast: () => undefined, useToast: () => ({ toasts: [] }) }));
vi.mock('@/i18n', () => ({ useTranslation: () => ({ t: (key: string) => key, language: 'en' }) }));
vi.mock('@/hooks/useWorkspace', () => ({ useWorkspacePath: () => (path: string) => path }));
vi.mock('@/themes/usePanelTheme', () => ({ usePanelTheme: () => ({ theme: 'default' }) }));
vi.mock('@/hooks/useEntitlements', () => ({
  usePlanAccess: () => ({ status: 'ready', module: () => true, channel: () => true, limit: () => -1 }),
}));
vi.mock('@/lib/entitlements-api', () => ({ fetchLimitUsage: async () => ({ usage: {} }) }));

import { OperatorCallProvider, useOperatorCall, type OperatorCallContextValue } from '@/features/calls/OperatorCallContext';
import { FloatingOperatorCallWindow } from '@/features/calls/FloatingOperatorCallWindow';
import { SidebarCallCard } from '@/components/inbox/SidebarCallCard';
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
const settle = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

/** An invitation sent from conv-1 that the visitor accepts. */
async function joined() {
  const view = render(<Panel open="conv-1" />);
  await act(async () => {
    await api.sendInvite({ workspaceId: 'ws-1', conversationId: 'conv-1', contactName: 'Sara', channel: 'audio', ttlSeconds: 60 });
  });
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
  h.connect.mockReset().mockResolvedValue(undefined);
  h.disconnect.mockReset().mockResolvedValue(undefined);
  h.stopSending.mockReset();
  h.end.mockReset().mockResolvedValue(SUMMARY);
  h.token.mockReset().mockResolvedValue({ ws_url: 'wss://lk.test', token: 'tok', turn: { urls: [] }, ice_policy: 'all' });
  h.getInvitation.mockReset().mockResolvedValue({ invitation: { ...INVITATION, status: 'joined', call_session_id: 'call-1' } });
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

describe('a call this side cannot join', () => {
  it.each(['the token', 'the connection'] as const)('%s fails: it is ended for the visitor too', async (what) => {
    const refused = new Error('Permission denied');
    if (what === 'the token') h.token.mockRejectedValue(refused); else h.connect.mockRejectedValue(refused);
    await joined();
    expect(api.surface).toMatchObject({ phase: 'terminal', terminalStatus: 'failed', errorMessage: 'Permission denied' });
    expect(h.end).toHaveBeenCalledTimes(1);
    expect(h.end).toHaveBeenCalledWith('call-1', 'failed');
  });

  it('nothing to end when no call was found', async () => {
    h.getInvitation.mockResolvedValue({ invitation: { ...INVITATION, status: 'joined' } });
    await joined();
    expect(api.surface.terminalStatus).toBe('failed');
    expect(h.end).not.toHaveBeenCalled();
  });
});
