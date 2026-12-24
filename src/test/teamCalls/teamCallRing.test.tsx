/**
 * Colleague calls in the web panel — the ring and the call
 * (docs/operations/TEAM_CALLS.md, "Web panel"; the API is
 * server/routes/teamCalls.ts):
 *
 *  - a realtime `team_call` event on the member's own channel, confirmed
 *    with GET /api/team-calls/:id, rings: the card above everything with the
 *    colleague's name, voice or video, the person silhouette (never a
 *    letter), the ringtone, and the system notification when the tab is
 *    hidden;
 *  - Answer sends this tab's device id and joins with the call's own token;
 *    Decline declines; the caller's own other tab does not ring;
 *  - the first answer wins: a tab stops when the call was answered
 *    elsewhere, also when its own answer lost the race;
 *  - a ring that ends unanswered leaves a missed-call toast;
 *  - every refusal is said in words, in the panel's language;
 *  - the per-tab device id lives in sessionStorage;
 *  - the ringing card never takes the focus (a key meant for the composer
 *    must not answer), the caller's ringback is the colleague call's own
 *    (a visitor call never silences it, nor it a visitor's), and a channel
 *    join that failed on its way is tried again;
 *  - the ringing card says `rang` once per call (platform web, this tab's
 *    device id), retried twice on a failure, never after a refusal; the
 *    caller says "Calling…" with no ringback until `rang_at`, then
 *    "Ringing…" with it;
 *  - a `team_message` on the same channel (a message, or a call's line in
 *    the team chat) makes the team chat read again at once.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, configure, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';

// The card is loaded on the first ring: a busy machine takes over a second.
configure({ asyncUtilTimeout: 10_000 });

const h = vi.hoisted(() => ({
  channels: new Map<string, { onEvent?: (p: unknown) => void; onStatus?: (s: string) => void }>(),
  /** How many of the next subscribes fail on their way (they say 'error', then answer a handle). */
  failJoins: 0,
  subscribes: 0,
  vendor: 'centrifugo',
  requests: [] as Array<{ method: string; path: string; body: Record<string, unknown> }>,
  planOn: true,
  chatOn: false,
  route: (() => ({ status: 404, body: { error: 'not_found' } })) as (req: { method: string; path: string; body: Record<string, unknown> }) => { status: number; body: unknown },
}));
const ringtone = vi.hoisted(() => ({ playing: false, listeners: new Set<() => void>() }));
const sound = vi.hoisted(() => ({
  startRingtone: vi.fn(), stopRingtone: vi.fn(), startRingback: vi.fn(), stopRingback: vi.fn(),
  startTeamRingback: vi.fn(), stopTeamRingback: vi.fn(), primeCallAudio: vi.fn(),
  isRingtonePlaying: vi.fn(() => ringtone.playing),
  onRingtonePlaying: vi.fn((listener: () => void) => {
    ringtone.listeners.add(listener);
    return () => { ringtone.listeners.delete(listener); };
  }),
}));
const toastSpy = vi.hoisted(() => ({ info: vi.fn(), error: vi.fn() }));
const live = vi.hoisted(() => ({
  connect: vi.fn(async () => undefined),
  disconnect: vi.fn(async () => undefined),
  state: 'idle' as string,
  opts: null as unknown,
}));

vi.mock('@/lib/apiBase', () => ({ API_BASE: '' }));
vi.mock('@/hooks/usePlatformRegion', () => ({
  usePlatformRegion: () => ({ allowedLocales: ['en', 'fa'], canSwitchLanguage: false }),
  usePanelLanguages: () => ({ locales: ['en', 'fa'], defaultLocale: 'en', switcher: false, ready: true }),
}));
vi.mock('@/realtime', () => ({
  resolveClientRealtimeProvider: async () => ({
    vendor: h.vendor,
    subscribe: async (channel: string, handlers: { onStatus?: (s: string) => void }) => {
      h.subscribes += 1;
      if (h.failJoins > 0) {
        // As a provider does when no token comes: it says so, and answers
        // with a handle all the same.
        h.failJoins -= 1;
        handlers.onStatus?.('error');
        return { unsubscribe: () => { /* nothing joined */ } };
      }
      h.channels.set(channel, handlers);
      handlers.onStatus?.('open');
      return { unsubscribe: () => { h.channels.delete(channel); } };
    },
  }),
}));
vi.mock('@/features/calls/callSound', () => sound);
vi.mock('@/hooks/useEntitlements', () => ({
  usePlanAccess: () => ({ status: h.planOn ? 'ready' : 'loading', feature: (k: string) => (k === 'team_calls' && h.planOn) || (k === 'inbox_team_chat' && h.chatOn), module: () => h.planOn, channel: () => h.planOn, limit: () => null }),
}));
vi.mock('@/lib/toast', () => ({ toast: toastSpy }));
vi.mock('@/hooks/useLiveKitCall', () => ({
  useLiveKitCall: (opts: unknown) => (live.opts = opts, {
    state: live.state, error: null, remote: [], localVideoTrack: null, micEnabled: true, cameraEnabled: false,
    connect: live.connect, disconnect: live.disconnect, toggleMic: vi.fn(), toggleCamera: vi.fn(),
    switchCamera: vi.fn(), canSwitchCamera: false, switchingCamera: false, setVideoQuality: vi.fn(),
    videoQuality: 'auto', setAudioOutput: vi.fn(async () => true),
  }),
}));

const { TeamCallProvider } = await import('@/features/teamCalls/TeamCallContext');
const { useTeamCall } = await import('@/features/teamCalls/teamCallState');
const { teamCallDeviceId, __resetTeamCallDeviceIdForTests } = await import('@/features/teamCalls/deviceId');
const { teamCallErrorKey } = await import('@/features/teamCalls/teamCallErrors');
const { TeamCallApiError } = await import('@/lib/team-calls-api');
const { runBeforeSignOut } = await import('@/features/auth/beforeSignOut');
const { I18nProvider } = await import('@/i18n');
const { default: en } = await import('@/i18n/locales/en');
const { default: fa } = await import('@/i18n/locales/fa');

const CHANNEL = 'ws:ws-1:user:me';
const PEER = { user_id: 'peer-1', name: 'Daniel Carter', avatar_url: null };

function call(over: Record<string, unknown> = {}) {
  const now = Date.now();
  return {
    id: 'c1', workspace_id: 'ws-1', channel: 'audio', state: 'ringing', outcome: null, role: 'callee',
    peer: PEER, answered_device_id: null, created_at: new Date(now).toISOString(), answered_at: null,
    ended_at: null, expires_at: new Date(now + 45_000).toISOString(), rang_at: null, ...over,
  };
}

const TOKEN = {
  token: 'lk-token', expires_at: 0, provider: 'livekit', rtc_url: null, ws_url: 'wss://lk.example.test',
  turn: { urls: [], username: null, credential: null }, ice_policy: 'all',
  network: { rtc_url: null, ws_url: null, region: null, provider: null },
};

function Probe() {
  const ctx = useTeamCall();
  return (
    <button
      type="button"
      data-testid="place"
      onClick={() => { void ctx?.placeCall({ workspaceId: 'ws-1', peer: PEER, channel: 'audio' }); }}
    >
      {ctx?.session?.phase ?? 'none'}
    </button>
  );
}

function mount(locale: 'en' | 'fa' = 'en', extra?: ReactNode) {
  return render(
    <I18nProvider initialLocale={locale} initialTranslations={locale === 'fa' ? fa : en}>
      <TeamCallProvider workspaceId="ws-1" userId="me">
        <Probe />
        {extra}
      </TeamCallProvider>
    </I18nProvider>,
  );
}

async function emit(state: string, callId = 'c1') {
  await waitFor(() => expect(h.channels.has(CHANNEL)).toBe(true));
  act(() => {
    h.channels.get(CHANNEL)!.onEvent?.({ kind: 'team_call', workspace_id: 'ws-1', call_id: callId, state, outcome: null });
  });
}

const sent = (method: string, path: string) => h.requests.filter((r) => r.method === method && r.path === path);

beforeEach(() => {
  h.channels.clear();
  h.failJoins = 0;
  h.subscribes = 0;
  h.vendor = 'centrifugo';
  h.requests = [];
  h.route = () => ({ status: 404, body: { error: 'not_found' } });
  h.planOn = true;
  h.chatOn = false;
  live.state = 'idle';
  live.opts = null;
  live.connect.mockClear();
  live.disconnect.mockClear();
  for (const fn of Object.values(sound)) fn.mockClear();
  ringtone.playing = false;
  ringtone.listeners.clear();
  toastSpy.info.mockClear();
  toastSpy.error.mockClear();
  sessionStorage.clear();
  __resetTeamCallDeviceIdForTests();
  vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit = {}) => {
    const path = String(input);
    const req = { method: (init.method || 'GET').toUpperCase(), path, body: init.body ? JSON.parse(String(init.body)) : {} };
    h.requests.push(req);
    const { status, body } = h.route(req);
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('the ring', () => {
  it('listens on the member\'s own channel and rings from a confirmed team_call event', async () => {
    h.route = (r) => (r.method === 'GET' && r.path === '/api/team-calls/c1' ? { status: 200, body: { call: call() } } : { status: 404, body: {} });
    mount();
    await emit('ringing');
    const card = await screen.findByRole('alertdialog');
    expect(card).toHaveTextContent('Daniel Carter');
    expect(card).toHaveTextContent('Incoming voice call');
    expect(sent('GET', '/api/team-calls/c1').length).toBeGreaterThan(0);
    expect(sound.startRingtone).toHaveBeenCalled();
    // The person silhouette, never a letter of the name.
    const glyph = card.querySelector('[data-team-call-avatar] svg[data-glyph="person"]');
    expect(glyph).not.toBeNull();
    for (const el of card.querySelectorAll('*')) {
      if (el.children.length === 0) expect(['D', 'DC', 'Da']).not.toContain((el.textContent || '').trim());
    }
  });

  it('does not listen while the workspace\'s plan has no colleague calls', async () => {
    h.planOn = false;
    mount();
    await new Promise((r) => setTimeout(r, 30));
    expect(h.channels.has(CHANNEL)).toBe(false);
  });

  it('listens for the team chat too, and passes a colleague\'s message on to the panel\'s notices', async () => {
    h.planOn = false;
    h.chatOn = true;
    const heard = vi.fn();
    const onMessage = (e: Event) => heard((e as CustomEvent).detail);
    window.addEventListener('team-chat:message', onMessage);
    mount();
    await waitFor(() => expect(h.channels.has(CHANNEL)).toBe(true));
    act(() => { h.channels.get(CHANNEL)!.onEvent?.({ kind: 'team_message', workspace_id: 'ws-1', message_id: 'm1', sender_id: 'u2', recipient_id: 'u1' }); });
    window.removeEventListener('team-chat:message', onMessage);
    expect(heard).toHaveBeenCalledWith(expect.objectContaining({ message_id: 'm1', sender_id: 'u2' }));
  });

  it('a video ring offers Answer with video and without', async () => {
    h.route = () => ({ status: 200, body: { call: call({ channel: 'video' }) } });
    mount();
    await emit('ringing');
    expect(await screen.findByRole('button', { name: 'Answer with video' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Answer without video' })).toBeInTheDocument();
    expect(screen.getByRole('alertdialog')).toHaveTextContent('Incoming video call');
  });

  it('does not ring for the member\'s own call placed in another tab', async () => {
    h.route = () => ({ status: 200, body: { call: call({ role: 'caller' }) } });
    mount();
    await emit('ringing');
    await waitFor(() => expect(sent('GET', '/api/team-calls/c1')).toHaveLength(1));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(sound.startRingtone).not.toHaveBeenCalled();
  });

  it('shows a system notification while the tab is hidden, when allowed, and closes it with the ring', async () => {
    const shown: Array<{ title: string; opts: NotificationOptions; close: ReturnType<typeof vi.fn> }> = [];
    class FakeNotification {
      static permission = 'granted';
      static requestPermission = vi.fn();
      onclick: (() => void) | null = null;
      close = vi.fn();
      constructor(title: string, opts: NotificationOptions) { shown.push({ title, opts, close: this.close }); }
    }
    vi.stubGlobal('Notification', FakeNotification);
    const vis = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    h.route = (r) => (r.path.endsWith('/decline') ? { status: 200, body: { call: call({ state: 'ended', outcome: 'declined' }) } } : { status: 200, body: { call: call() } });
    mount();
    await emit('ringing');
    await screen.findByRole('alertdialog');
    expect(shown).toHaveLength(1);
    expect(shown[0].title).toBe('Daniel Carter');
    expect(shown[0].opts).toMatchObject({ body: 'Incoming voice call', tag: 'team-call-c1' });
    // Permission is never asked by a ring.
    expect(FakeNotification.requestPermission).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Decline' }));
    await waitFor(() => expect(shown[0].close).toHaveBeenCalled());
    vis.mockRestore();
  });

  it('is in Persian, right to left, for a Persian panel', async () => {
    h.route = () => ({ status: 200, body: { call: call() } });
    mount('fa');
    await emit('ringing');
    const card = await screen.findByRole('alertdialog');
    expect(card).toHaveAttribute('dir', 'rtl');
    expect(card).toHaveTextContent('تماس صوتی ورودی');
    expect(screen.getByRole('button', { name: 'رد تماس' })).toBeInTheDocument();
  });
});

describe('the ringing card and the listener', () => {
  it('never takes the focus from what the member is typing', async () => {
    h.route = () => ({ status: 200, body: { call: call({ channel: 'video' }) } });
    mount('en', <textarea aria-label="Reply" />);
    const composer = screen.getByRole('textbox', { name: 'Reply' });
    composer.focus();
    await emit('ringing');
    await screen.findByRole('button', { name: 'Answer with video' });
    expect(document.activeElement).toBe(composer);
    expect(sent('POST', '/api/team-calls/c1/accept')).toHaveLength(0);
  });

  it('rings even when the first confirming read failed (the event comes once)', async () => {
    let reads = 0;
    h.route = (r) => {
      if (r.method === 'GET' && r.path === '/api/team-calls/c1') {
        reads += 1;
        return reads === 1 ? { status: 503, body: { error: 'entitlement_status_unavailable' } } : { status: 200, body: { call: call() } };
      }
      return { status: 404, body: {} };
    };
    mount();
    await emit('ringing');
    expect(await screen.findByRole('alertdialog', {}, { timeout: 4_000 })).toHaveTextContent('Daniel Carter');
    expect(reads).toBe(2);
  });

  it('a 404 on the confirming read is final: no ring, no read again', async () => {
    h.route = () => ({ status: 404, body: { error: 'not_found' } });
    mount();
    await emit('ringing');
    await new Promise((r) => setTimeout(r, 1_800));
    expect(sent('GET', '/api/team-calls/c1')).toHaveLength(1);
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('joins the member\'s channel again when a join failed on its way', async () => {
    h.failJoins = 1;
    // The Centrifugo provider joins again behind the same handle
    // (centrifugoChannelLifecycle.test.ts); this one's handle stays silent.
    h.vendor = 'supabase';
    h.route = () => ({ status: 200, body: { call: call() } });
    mount();
    // The first join said 'error' and answered a handle; the retry (2 s) joins.
    await waitFor(() => expect(h.subscribes).toBe(2), { timeout: 4_000 });
    await emit('ringing');
    expect(await screen.findByRole('alertdialog')).toHaveTextContent('Daniel Carter');
  });
});

describe('the ringback', () => {
  it('is the colleague call\'s own: a visitor call\'s stop never silences it, nor its stop a visitor\'s', async () => {
    const real = await vi.importActual<typeof import('@/features/calls/callSound')>('@/features/calls/callSound');
    real.startTeamRingback();
    expect(real.isTeamRingbackActive()).toBe(true);
    // The visitor call's surface stops its ringback on every phase change.
    real.stopRingback('phase:idle');
    expect(real.isTeamRingbackActive()).toBe(true);
    real.startRingback();
    real.stopTeamRingback('answered');
    expect(real.isTeamRingbackActive()).toBe(false);
    expect(real.isRingbackActive()).toBe(true);
    real.stopRingback('test_end');
  });
});

describe('rang: this tab shows the ring', () => {
  it('says so once per call, as the web, with this tab\'s device id', async () => {
    h.route = (r) => {
      if (r.method === 'GET' && r.path === '/api/team-calls/c1') return { status: 200, body: { call: call() } };
      if (r.method === 'POST' && r.path === '/api/team-calls/c1/rang') return { status: 200, body: { call: call({ rang_at: new Date().toISOString() }) } };
      return { status: 404, body: {} };
    };
    mount();
    await emit('ringing');
    await screen.findByRole('alertdialog');
    await waitFor(() => expect(sent('POST', '/api/team-calls/c1/rang')).toHaveLength(1));
    expect(sent('POST', '/api/team-calls/c1/rang')[0].body).toEqual({ device_id: teamCallDeviceId(), platform: 'web' });
    // Further events and reads of the same ring do not say it again.
    await emit('ringing');
    await new Promise((r) => setTimeout(r, 50));
    expect(sent('POST', '/api/team-calls/c1/rang')).toHaveLength(1);
  });

  it('tries a failed rang twice more, a few seconds apart, then drops it', async () => {
    h.route = (r) => {
      if (r.method === 'GET' && r.path === '/api/team-calls/c1') return { status: 200, body: { call: call() } };
      if (r.method === 'POST' && r.path === '/api/team-calls/c1/rang') return { status: 503, body: { error: 'unavailable' } };
      return { status: 404, body: {} };
    };
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
    try {
      mount();
      await emit('ringing');
      await screen.findByRole('alertdialog');
      await waitFor(() => expect(sent('POST', '/api/team-calls/c1/rang')).toHaveLength(1));
      await act(async () => { await vi.advanceTimersByTimeAsync(3_000); });
      expect(sent('POST', '/api/team-calls/c1/rang')).toHaveLength(2);
      await act(async () => { await vi.advanceTimersByTimeAsync(3_000); });
      expect(sent('POST', '/api/team-calls/c1/rang')).toHaveLength(3);
      await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
      expect(sent('POST', '/api/team-calls/c1/rang')).toHaveLength(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('never tries again after a refusal (409 not_ringing)', async () => {
    h.route = (r) => {
      if (r.method === 'GET' && r.path === '/api/team-calls/c1') return { status: 200, body: { call: call() } };
      if (r.method === 'POST' && r.path === '/api/team-calls/c1/rang') return { status: 409, body: { error: 'not_ringing', call: call({ state: 'missed', outcome: 'missed' }) } };
      return { status: 404, body: {} };
    };
    mount();
    await emit('ringing');
    await screen.findByRole('alertdialog');
    await waitFor(() => expect(sent('POST', '/api/team-calls/c1/rang')).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 3_500));
    expect(sent('POST', '/api/team-calls/c1/rang')).toHaveLength(1);
  }, 10_000);
});

describe('rang waits until the ring can be perceived here', () => {
  const route = (r: { method: string; path: string }) => {
    if (r.method === 'GET' && r.path === '/api/team-calls/c1') return { status: 200, body: { call: call() } };
    if (r.method === 'POST' && r.path === '/api/team-calls/c1/rang') return { status: 200, body: { call: call({ rang_at: new Date().toISOString() }) } };
    return { status: 404, body: {} };
  };
  const rangs = () => sent('POST', '/api/team-calls/c1/rang');
  const pause = () => new Promise((r) => setTimeout(r, 50));

  it('a hidden tab with no sound and no notification says nothing, then says it when the tab is shown', async () => {
    let state: DocumentVisibilityState = 'hidden';
    const vis = vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => state);
    try {
      h.route = route;
      mount();
      await emit('ringing');
      await screen.findByRole('alertdialog');
      await pause();
      expect(rangs()).toHaveLength(0);
      state = 'visible';
      act(() => { document.dispatchEvent(new Event('visibilitychange')); });
      await waitFor(() => expect(rangs()).toHaveLength(1));
      expect(rangs()[0].body).toEqual({ device_id: teamCallDeviceId(), platform: 'web' });
    } finally {
      vis.mockRestore();
    }
  });

  it('a hidden tab says it once its ringtone really sounds (the audio unlocked)', async () => {
    const vis = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    try {
      h.route = route;
      mount();
      await emit('ringing');
      await screen.findByRole('alertdialog');
      await pause();
      expect(rangs()).toHaveLength(0);
      ringtone.playing = true;
      act(() => { for (const listener of [...ringtone.listeners]) listener(); });
      await waitFor(() => expect(rangs()).toHaveLength(1));
    } finally {
      vis.mockRestore();
    }
  });

  it('a hidden tab whose ringtone already sounds says it at once', async () => {
    ringtone.playing = true;
    const vis = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    try {
      h.route = route;
      mount();
      await emit('ringing');
      await screen.findByRole('alertdialog');
      await waitFor(() => expect(rangs()).toHaveLength(1));
    } finally {
      vis.mockRestore();
    }
  });

  it('a hidden tab whose ringtone starts as the ring is set up says it (no listener yet when it started)', async () => {
    // A running AudioContext starts the tone synchronously, from the
    // provider's ring effect: after the card's effect decided to wait, before
    // the wait subscribed to anything (review of #409).
    sound.startRingtone.mockImplementationOnce(() => {
      ringtone.playing = true;
      for (const listener of [...ringtone.listeners]) listener();
    });
    const vis = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    try {
      h.route = route;
      mount();
      await emit('ringing');
      await screen.findByRole('alertdialog');
      await waitFor(() => expect(rangs()).toHaveLength(1));
      await pause();
      expect(rangs()).toHaveLength(1);
    } finally {
      vis.mockRestore();
    }
  });

  it('a hidden tab that showed its system notification says it at once', async () => {
    class FakeNotification {
      static permission = 'granted';
      static requestPermission = vi.fn();
      onclick: (() => void) | null = null;
      close = vi.fn();
    }
    vi.stubGlobal('Notification', FakeNotification);
    const vis = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    try {
      h.route = route;
      mount();
      await emit('ringing');
      await screen.findByRole('alertdialog');
      await waitFor(() => expect(rangs()).toHaveLength(1));
    } finally {
      vis.mockRestore();
    }
  });

  it('never says it once the ring is over, whatever happens after', async () => {
    let state: DocumentVisibilityState = 'hidden';
    const vis = vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => state);
    let over = false;
    try {
      h.route = (r) => (r.method === 'GET' && r.path === '/api/team-calls/c1'
        ? { status: 200, body: { call: over ? call({ state: 'cancelled', outcome: 'cancelled' }) : call() } }
        : route(r));
      mount();
      await emit('ringing');
      await screen.findByRole('alertdialog');
      over = true;
      await emit('cancelled');
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
      state = 'visible';
      ringtone.playing = true;
      act(() => {
        document.dispatchEvent(new Event('visibilitychange'));
        for (const listener of [...ringtone.listeners]) listener();
      });
      await pause();
      expect(rangs()).toHaveLength(0);
    } finally {
      vis.mockRestore();
    }
  });
});

describe('the caller\'s "Ringing…" never goes back', () => {
  it('a stale ringing read without rang_at that answers after one with it changes nothing', async () => {
    const stamp = new Date().toISOString();
    const held: Array<() => void> = [];
    let gets = 0;
    vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit = {}) => {
      const path = String(input);
      const method = (init.method || 'GET').toUpperCase();
      h.requests.push({ method, path, body: init.body ? JSON.parse(String(init.body)) : {} });
      const respond = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
      if (method === 'POST' && path === '/api/team-calls') return respond({ call: call({ role: 'caller' }) }, 201);
      if (method === 'GET' && path === '/api/team-calls/c1') {
        gets += 1;
        if (gets === 1) {
          // The first read left before the stamp and answers last.
          return new Promise<Response>((resolve) => { held.push(() => resolve(respond({ call: call({ role: 'caller' }) }))); });
        }
        return respond({ call: call({ role: 'caller', rang_at: stamp }) });
      }
      return respond({}, 404);
    }));
    mount();
    fireEvent.click(screen.getByTestId('place'));
    expect(await screen.findByText('Calling…')).toBeInTheDocument();
    await emit('ringing'); // read 1: held
    await emit('ringing'); // read 2: with rang_at
    expect(await screen.findByText('Ringing…')).toBeInTheDocument();
    expect(sound.startTeamRingback).toHaveBeenCalledTimes(1);
    sound.stopTeamRingback.mockClear();
    await act(async () => { held.forEach((release) => release()); await new Promise((r) => setTimeout(r, 30)); });
    expect(screen.getByText('Ringing…')).toBeInTheDocument();
    expect(screen.queryByText('Calling…')).toBeNull();
    expect(sound.stopTeamRingback).not.toHaveBeenCalled();
    expect(sound.startTeamRingback).toHaveBeenCalledTimes(1);
  });

  it('takes rang_at from the realtime event itself', async () => {
    h.route = (r) => {
      if (r.method === 'POST' && r.path === '/api/team-calls') return { status: 201, body: { call: call({ role: 'caller' }) } };
      return { status: 503, body: { error: 'unavailable' } };
    };
    mount();
    fireEvent.click(screen.getByTestId('place'));
    expect(await screen.findByText('Calling…')).toBeInTheDocument();
    await waitFor(() => expect(h.channels.has(CHANNEL)).toBe(true));
    act(() => {
      h.channels.get(CHANNEL)!.onEvent?.({ kind: 'team_call', workspace_id: 'ws-1', call_id: 'c1', state: 'ringing', outcome: null, rang_at: new Date().toISOString() });
    });
    expect(await screen.findByText('Ringing…')).toBeInTheDocument();
    expect(sound.startTeamRingback).toHaveBeenCalledTimes(1);
  });
});

describe('a rang_at that comes while the call is still being placed', () => {
  it('is kept for the placement\'s answer: "Ringing…" at once, not at the next read', async () => {
    const rangAt = new Date().toISOString();
    let answerPlace: (() => void) | null = null;
    const placed = new Promise<void>((resolve) => { answerPlace = resolve; });
    h.route = (r) => {
      if (r.method === 'POST' && r.path === '/api/team-calls') return { status: 201, body: { call: call({ role: 'caller' }) } };
      // Every read fails: only the event's own stamp can say "Ringing…".
      return { status: 503, body: { error: 'unavailable' } };
    };
    const realFetch = globalThis.fetch;
    vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit = {}) => {
      if ((init.method || 'GET').toUpperCase() === 'POST' && String(input) === '/api/team-calls') await placed;
      return realFetch(input, init);
    }));
    mount();
    await waitFor(() => expect(h.channels.has(CHANNEL)).toBe(true));
    fireEvent.click(screen.getByTestId('place'));
    await waitFor(() => expect(screen.getByTestId('place')).toHaveTextContent('placing'));
    // An old phone's push stamped the ring before the placement answered.
    act(() => {
      h.channels.get(CHANNEL)!.onEvent?.({ kind: 'team_call', workspace_id: 'ws-1', call_id: 'c1', state: 'ringing', outcome: null, rang_at: rangAt });
    });
    act(() => { answerPlace!(); });
    expect(await screen.findByText('Ringing…')).toBeInTheDocument();
    expect(sound.startTeamRingback).toHaveBeenCalledTimes(1);
  });

  it('a stamp of another call heard while placing is not taken', async () => {
    let answerPlace: (() => void) | null = null;
    const placed = new Promise<void>((resolve) => { answerPlace = resolve; });
    h.route = (r) => {
      if (r.method === 'POST' && r.path === '/api/team-calls') return { status: 201, body: { call: call({ role: 'caller' }) } };
      return { status: 503, body: { error: 'unavailable' } };
    };
    const realFetch = globalThis.fetch;
    vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit = {}) => {
      if ((init.method || 'GET').toUpperCase() === 'POST' && String(input) === '/api/team-calls') await placed;
      return realFetch(input, init);
    }));
    mount();
    await waitFor(() => expect(h.channels.has(CHANNEL)).toBe(true));
    fireEvent.click(screen.getByTestId('place'));
    await waitFor(() => expect(screen.getByTestId('place')).toHaveTextContent('placing'));
    act(() => {
      h.channels.get(CHANNEL)!.onEvent?.({ kind: 'team_call', workspace_id: 'ws-1', call_id: 'other', state: 'ringing', outcome: null, rang_at: new Date().toISOString() });
    });
    act(() => { answerPlace!(); });
    expect(await screen.findByText('Calling…')).toBeInTheDocument();
    expect(screen.queryByText('Ringing…')).toBeNull();
    expect(sound.startTeamRingback).not.toHaveBeenCalled();
  });
});

describe('answer and decline', () => {
  it('Answer sends this tab\'s device id, then joins with the call\'s own token', async () => {
    let answeredBy = '';
    h.route = (r) => {
      if (r.path === '/api/team-calls/c1/accept') {
        answeredBy = String(r.body.device_id);
        return { status: 200, body: { call: call({ state: 'connecting', answered_device_id: answeredBy }) } };
      }
      if (r.path === '/api/team-calls/c1/token') return { status: 200, body: TOKEN };
      if (r.path === '/api/team-calls/c1/hangup') return { status: 200, body: { call: call({ state: 'ended', outcome: 'completed' }) } };
      return { status: 200, body: { call: answeredBy ? call({ state: 'connecting', answered_device_id: answeredBy }) : call() } };
    };
    mount();
    await emit('ringing');
    fireEvent.click(await screen.findByRole('button', { name: 'Answer' }));
    await waitFor(() => expect(sent('POST', '/api/team-calls/c1/accept')).toHaveLength(1));
    expect(answeredBy).toMatch(/^web-[a-z0-9]{8,}$/);
    expect(answeredBy).toBe(teamCallDeviceId());
    expect(sound.stopRingtone).toHaveBeenCalled();
    await waitFor(() => expect(live.connect).toHaveBeenCalledTimes(1));
    expect(sent('POST', '/api/team-calls/c1/token')).toHaveLength(1);
    expect(live.connect).toHaveBeenCalledWith(expect.objectContaining({ wsUrl: 'wss://lk.example.test', token: 'lk-token' }));
    // A camera that cannot open never fails the join (that would end the call for both).
    expect(live.opts).toMatchObject({ publishMic: true, cameraOptional: true });
    await waitFor(() => expect(document.querySelector('[data-team-call="window"]')).toHaveAttribute('data-team-call-phase', 'active'));
    // Hang up once the answer went through.
    fireEvent.click(screen.getByRole('button', { name: 'Hang up' }));
    await waitFor(() => expect(sent('POST', '/api/team-calls/c1/hangup')).toHaveLength(1));
  });

  it('a member taken out of the room sees the call over at once, with nothing read or sent', async () => {
    h.route = (r) => (r.path.endsWith('/token')
      ? { status: 200, body: TOKEN }
      : { status: 200, body: { call: r.path.endsWith('/accept') || live.connect.mock.calls.length ? call({ state: 'active' }) : call() } });
    mount();
    await emit('ringing');
    fireEvent.click(await screen.findByRole('button', { name: 'Answer' }));
    const card = () => document.querySelector('[data-team-call="window"]');
    await waitFor(() => expect(card()).toHaveAttribute('data-team-call-phase', 'active'));
    const before = h.requests.length;
    act(() => { (live.opts as { onRemoved(): void }).onRemoved(); });
    expect(card()).toHaveAttribute('data-team-call-phase', 'ended');
    expect(card()).toHaveTextContent('Call ended');
    expect(h.requests).toHaveLength(before);
  });

  it('Decline declines and stops the ring', async () => {
    h.route = (r) => (r.path.endsWith('/decline')
      ? { status: 200, body: { call: call({ state: 'ended', outcome: 'declined' }) } }
      : { status: 200, body: { call: call() } });
    mount();
    await emit('ringing');
    fireEvent.click(await screen.findByRole('button', { name: 'Decline' }));
    await waitFor(() => expect(sent('POST', '/api/team-calls/c1/decline')).toHaveLength(1));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(sound.stopRingtone).toHaveBeenCalled();
    expect(sent('POST', '/api/team-calls/c1/accept')).toHaveLength(0);
    expect(toastSpy.info).not.toHaveBeenCalled();
  });
});

describe('the first answer wins', () => {
  it('stops when the next change shows it answered on another device', async () => {
    let answered = false;
    h.route = () => ({ status: 200, body: { call: answered ? call({ state: 'connecting', answered_device_id: 'ios-7f3a' }) : call() } });
    mount();
    await emit('ringing');
    await screen.findByRole('alertdialog');
    answered = true;
    await emit('connecting');
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(sound.stopRingtone).toHaveBeenCalled();
    expect(sent('POST', '/api/team-calls/c1/accept')).toHaveLength(0);
    expect(live.connect).not.toHaveBeenCalled();
    expect(toastSpy.info).not.toHaveBeenCalled();
  });

  it('stops when its own answer lost the race (409 not_ringing)', async () => {
    h.route = (r) => (r.path.endsWith('/accept')
      ? { status: 409, body: { error: 'not_ringing', call: call({ state: 'connecting', answered_device_id: 'android-9' }) } }
      : { status: 200, body: { call: call() } });
    mount();
    await emit('ringing');
    fireEvent.click(await screen.findByRole('button', { name: 'Answer' }));
    await waitFor(() => expect(screen.getByTestId('place')).toHaveTextContent('none'));
    expect(document.querySelector('[data-team-call]')).toBeNull();
    expect(sent('POST', '/api/team-calls/c1/token')).toHaveLength(0);
    expect(live.connect).not.toHaveBeenCalled();
    expect(sent('POST', '/api/team-calls/c1/hangup')).toHaveLength(0);
  });

  it('a ring that ends unanswered leaves a missed-call toast, once', async () => {
    let over = false;
    h.route = () => ({ status: 200, body: { call: over ? call({ state: 'missed', outcome: 'missed' }) : call() } });
    mount();
    await emit('ringing');
    await screen.findByRole('alertdialog');
    over = true;
    await emit('missed');
    await waitFor(() => expect(toastSpy.info).toHaveBeenCalledWith('Missed voice call', { description: 'From Daniel Carter' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    await emit('missed');
    await new Promise((r) => setTimeout(r, 30));
    expect(toastSpy.info).toHaveBeenCalledTimes(1);
  });
});

describe('the missed-call toast across tabs', () => {
  it('another tab of the member that already told it: this tab stays quiet (BroadcastChannel, by call id)', async () => {
    const open = new Set<{ name: string; onmessage: ((e: MessageEvent) => void) | null }>();
    class Bus {
      onmessage: ((e: MessageEvent) => void) | null = null;
      constructor(readonly name: string) { open.add(this); }
      postMessage(data: unknown) {
        for (const o of open) if (o !== this && o.name === this.name) queueMicrotask(() => o.onmessage?.({ data } as MessageEvent));
      }
      close() { open.delete(this); }
    }
    vi.stubGlobal('BroadcastChannel', Bus);
    const { createMissedCallOnce } = await import('@/features/teamCalls/missedCallOnce');
    const otherTab = createMissedCallOnce('team-call-missed:me');
    let over = false;
    h.route = () => ({ status: 200, body: { call: over ? call({ state: 'missed', outcome: 'missed' }) : call() } });
    mount();
    await emit('ringing');
    await screen.findByRole('alertdialog');
    const otherToast = vi.fn();
    otherTab.tell('c1', otherToast);
    await new Promise((r) => setTimeout(r, 200));
    expect(otherToast).toHaveBeenCalledTimes(1);
    over = true;
    await emit('missed');
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    await new Promise((r) => setTimeout(r, 250));
    expect(toastSpy.info).not.toHaveBeenCalled();
    otherTab.close();
  });
});

describe('placing a call', () => {
  it('says "Calling…" without ringback until the colleague\'s phone rang, then "Ringing…" with it, and joins once answered', async () => {
    let rang = false;
    let answered = false;
    h.route = (r) => {
      if (r.method === 'POST' && r.path === '/api/team-calls') return { status: 201, body: { call: call({ role: 'caller' }) } };
      if (r.path === '/api/team-calls/c1/token') return { status: 200, body: TOKEN };
      return { status: 200, body: { call: call({
        role: 'caller',
        ...(rang ? { rang_at: new Date().toISOString() } : {}),
        ...(answered ? { state: 'connecting', answered_device_id: 'ios-1' } : {}),
      }) } };
    };
    mount();
    fireEvent.click(screen.getByTestId('place'));
    // The click only unlocks the page's audio: nothing plays yet.
    expect(sound.primeCallAudio).toHaveBeenCalled();
    await waitFor(() => expect(screen.getByTestId('place')).toHaveTextContent('outgoing'));
    expect(sent('POST', '/api/team-calls')[0].body).toEqual({ workspace_id: 'ws-1', callee_id: 'peer-1', channel: 'audio' });
    expect(await screen.findByText('Calling…')).toBeInTheDocument();
    expect(screen.queryByText('Ringing…')).toBeNull();
    expect(sound.startTeamRingback).not.toHaveBeenCalled();
    // A phone of the colleague rang: the server's event, then its read.
    rang = true;
    await emit('ringing');
    expect(await screen.findByText('Ringing…')).toBeInTheDocument();
    expect(sound.startTeamRingback).toHaveBeenCalledTimes(1);
    answered = true;
    await emit('connecting');
    await waitFor(() => expect(live.connect).toHaveBeenCalledTimes(1));
    expect(sound.stopTeamRingback).toHaveBeenCalled();
    // The visitor call's ringback is never touched by a colleague call.
    expect(sound.startRingback).not.toHaveBeenCalled();
    expect(sound.stopRingback).not.toHaveBeenCalled();
  });

  it('says a refusal in words', async () => {
    h.route = () => ({ status: 409, body: { error: 'callee_busy' } });
    mount();
    fireEvent.click(screen.getByTestId('place'));
    await waitFor(() => expect(toastSpy.error).toHaveBeenCalledWith('Daniel Carter is on another call right now.'));
    expect(screen.getByTestId('place')).toHaveTextContent('none');
    expect(sound.startTeamRingback).not.toHaveBeenCalled();
    expect(sound.stopRingback).not.toHaveBeenCalled();
  });

  it.each([
    ['refused because a colleague called at the same moment: their call rings instead', 'caller_busy'],
    ['refused for another reason while a colleague calls: their call rings, and the reason is said', 'callee_not_found'],
  ])('%s', async (_name, code) => {
    let refuse: () => void = () => {};
    const placed = new Promise<void>((r) => { refuse = r; });
    const answer = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      if (init?.method === 'POST' && String(input) === '/api/team-calls') await placed;
      return answer(input, init);
    });
    h.route = (r) => (r.method === 'POST' && r.path === '/api/team-calls'
      ? { status: code === 'caller_busy' ? 409 : 404, body: { error: code } }
      : { status: 200, body: { call: call({ id: 'c2' }) } });
    mount();
    fireEvent.click(screen.getByTestId('place'));
    await emit('ringing', 'c2');
    expect(screen.getByTestId('place')).toHaveTextContent('placing');
    act(() => refuse());
    expect(await screen.findByRole('alertdialog')).toHaveTextContent('Daniel Carter');
    if (code === 'caller_busy') expect(toastSpy.error).not.toHaveBeenCalled();
    else await waitFor(() => expect(toastSpy.error).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole('button', { name: 'Decline' }));
    await waitFor(() => expect(sent('POST', '/api/team-calls/c2/decline')).toHaveLength(1));
  });

  it('refused while the colleague\'s ring is already over: the words of the refusal', async () => {
    h.route = (r) => (r.method === 'POST' && r.path === '/api/team-calls'
      ? { status: 409, body: { error: 'caller_busy' } }
      : { status: 200, body: { call: call({ id: 'c2', state: 'cancelled', outcome: 'cancelled' }) } });
    mount();
    await waitFor(() => expect(h.channels.has(CHANNEL)).toBe(true));
    fireEvent.click(screen.getByTestId('place'));
    await emit('ringing', 'c2');
    await waitFor(() => expect(toastSpy.error).toHaveBeenCalledWith("You're already on a call."));
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('says a refusal in the panel\'s language', async () => {
    h.route = () => ({ status: 422, body: { error: 'limit_reached', limit: 'max_call_minutes_per_month', reason: 'limit', max: 100, used: 100 } });
    mount('fa');
    fireEvent.click(screen.getByTestId('place'));
    await waitFor(() => expect(toastSpy.error).toHaveBeenCalledWith('دقیقه‌های تماس این ماه پلن شما تمام شده است.'));
  });
});

describe('leaving the panel while a call is on', () => {
  const placedCall = () => {
    h.route = (r) => (r.method === 'POST' && r.path === '/api/team-calls'
      ? { status: 201, body: { call: call({ role: 'caller' }) } }
      : { status: 200, body: { call: call({ role: 'caller' }) } });
  };
  const hangups = () => sent('POST', '/api/team-calls/c1/hangup');

  it('the browser asks while a call is placed or on, not for a ring here nor once it is over', async () => {
    const asks = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
    placedCall();
    mount();
    expect(asks()).toBe(false);
    fireEvent.click(screen.getByTestId('place'));
    await waitFor(() => expect(screen.getByTestId('place')).toHaveTextContent('placing'));
    expect(asks()).toBe(true);
    await waitFor(() => expect(screen.getByTestId('place')).toHaveTextContent('outgoing'));
    expect(asks()).toBe(true);
    expect(hangups(), 'asked is not left').toHaveLength(0);
    fireEvent.click(await screen.findByRole('button', { name: 'Hang up' }));
    await waitFor(() => expect(screen.getByTestId('place')).toHaveTextContent(/none|ended/));
    expect(asks()).toBe(false);
    h.route = () => ({ status: 200, body: { call: call({ id: 'c2' }) } });
    await emit('ringing', 'c2');
    await screen.findByRole('alertdialog');
    expect(asks(), 'a ring goes on elsewhere').toBe(false);
  });

  it('hangs up a call that rings, so the colleague\'s phone stops', async () => {
    placedCall();
    const view = mount();
    fireEvent.click(screen.getByTestId('place'));
    await waitFor(() => expect(screen.getByTestId('place')).toHaveTextContent('outgoing'));
    view.unmount();
    await waitFor(() => expect(hangups()).toHaveLength(1));
  });

  it('hangs up one still being placed once its answer comes', async () => {
    placedCall();
    const view = mount();
    fireEvent.click(screen.getByTestId('place'));
    expect(screen.getByTestId('place')).toHaveTextContent('placing');
    view.unmount();
    await waitFor(() => expect(hangups()).toHaveLength(1));
  });

  it('hangs up one whose answer from this tab was on its way', async () => {
    h.route = (r) => (r.path.endsWith('/accept')
      ? { status: 200, body: { call: call({ state: 'connecting', answered_device_id: teamCallDeviceId() }) } }
      : { status: 200, body: { call: call() } });
    const view = mount();
    await emit('ringing');
    fireEvent.click(await screen.findByRole('button', { name: 'Answer' }));
    expect(screen.getByTestId('place')).toHaveTextContent('answering');
    view.unmount();
    await waitFor(() => expect(hangups()).toHaveLength(1));
  });

  it('leaves a ring to the member\'s other tabs and phones', async () => {
    h.route = () => ({ status: 200, body: { call: call() } });
    const view = mount();
    await emit('ringing');
    await screen.findByRole('alertdialog');
    view.unmount();
    await new Promise((r) => setTimeout(r, 20));
    expect(sent('POST', '/api/team-calls/c1/decline')).toHaveLength(0);
    expect(hangups()).toHaveLength(0);
  });

  it('a sign-out waits for the hang-up, which needs the session', async () => {
    placedCall();
    mount();
    fireEvent.click(screen.getByTestId('place'));
    await waitFor(() => expect(screen.getByTestId('place')).toHaveTextContent('outgoing'));
    await act(async () => { await runBeforeSignOut(); });
    expect(hangups()).toHaveLength(1);
    expect(screen.getByTestId('place')).toHaveTextContent('none');
  });

  it('a sign-out also waits for a call hung up while it was being placed', async () => {
    placedCall();
    const HangUp = () => {
      const ctx = useTeamCall();
      return <button type="button" data-testid="hang-up" onClick={() => { void ctx?.hangUp(); }} />;
    };
    mount('en', <HangUp />);
    // The server takes a moment to place it.
    const answerNow = globalThis.fetch;
    vi.stubGlobal('fetch', async (...args: Parameters<typeof fetch>) => {
      await new Promise((r) => setTimeout(r, 30));
      return answerNow(...args);
    });
    fireEvent.click(screen.getByTestId('place'));
    fireEvent.click(screen.getByTestId('hang-up'));
    expect(screen.getByTestId('place')).toHaveTextContent('none');
    let toldBeforeSignOut = 0;
    await act(async () => { await runBeforeSignOut(); toldBeforeSignOut = hangups().length; });
    expect(toldBeforeSignOut).toBe(1);
  });
});

describe('the error words', () => {
  const err = (status: number, body: Record<string, unknown>) => new TeamCallApiError(status, String(body.error), body);
  const words = (e: unknown) => {
    const key = teamCallErrorKey(e).split('.');
    return key.reduce<unknown>((acc, part) => (acc as Record<string, unknown>)[part], en) as string;
  };

  it('names every refusal of the API', () => {
    expect(words(err(409, { error: 'callee_busy' }))).toBe('{{name}} is on another call right now.');
    expect(words(err(409, { error: 'caller_busy' }))).toBe("You're already on a call.");
    expect(words(err(429, { error: 'too_many_calls' }))).toMatch(/Too many calls/);
    expect(words(err(422, { error: 'limit_reached', limit: 'max_concurrent_calls' }))).toMatch(/at the same time/);
    expect(words(err(422, { error: 'limit_reached', limit: 'max_call_minutes_per_month' }))).toMatch(/minutes for this month/);
    expect(words(err(422, { error: 'limit_reached', limit: 'max_concurrent_calls', reason: 'usage_unavailable' }))).toMatch(/can't be checked/);
    expect(words(err(403, { error: 'upgrade_required', feature: 'team_calls' }))).toBe("Colleague calls aren't in this workspace's plan.");
    expect(words(err(403, { error: 'upgrade_required', capability: 'voice_video.video', reason: 'plan' }))).toMatch(/This kind of call/);
    expect(words(err(403, { error: 'upgrade_required', capability: 'voice_video.voice', reason: 'runtime' }))).toMatch(/switched off/);
    expect(words(err(403, { error: 'not_a_member' }))).toMatch(/active member/);
    expect(words(err(503, { error: 'entitlement_status_unavailable' }))).toMatch(/plan can't be checked/);
    expect(words(err(503, { error: 'provider_not_ready' }))).toMatch(/aren't set up/);
    expect(words(err(503, { error: 'provider_unreachable' }))).toMatch(/aren't available right now/);
    expect(words(err(0, { error: 'network' }))).toMatch(/No connection/);
    expect(words(err(500, { error: 'internal_error' }))).toBe("The call couldn't be placed. Try again.");
    expect(words(Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' }))).toMatch(/microphone/);
  });

  it('has every word in Persian and Turkish too', async () => {
    const { default: tr } = await import('@/i18n/locales/tr');
    const keys = Object.keys(en.teamCall.errors) as Array<keyof typeof en.teamCall.errors>;
    for (const k of keys) {
      expect(fa.teamCall.errors[k], `fa ${k}`).toMatch(/[؀-ۿ]/);
      expect(tr.teamCall.errors[k], `tr ${k}`).toBeTruthy();
      expect(tr.teamCall.errors[k], `tr ${k}`).not.toBe(en.teamCall.errors[k]);
    }
  });
});

describe('the device id', () => {
  it('is web-<random>, one per tab, kept in sessionStorage across a reload', () => {
    const id = teamCallDeviceId();
    expect(id).toMatch(/^web-[a-z0-9]{8,64}$/);
    expect(teamCallDeviceId()).toBe(id);
    expect(sessionStorage.getItem('team_call_device_id')).toBe(id);
    __resetTeamCallDeviceIdForTests(); // a reload: the module forgets, the tab's storage does not
    expect(teamCallDeviceId()).toBe(id);
    sessionStorage.clear();
    __resetTeamCallDeviceIdForTests(); // another tab
    expect(teamCallDeviceId()).not.toBe(id);
  });

  it('works without sessionStorage', () => {
    const spy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('denied'); });
    const id = teamCallDeviceId();
    expect(id).toMatch(/^web-/);
    expect(teamCallDeviceId()).toBe(id);
    spy.mockRestore();
  });
});

describe('the team chat on the member\'s channel', () => {
  // A call's line is written when the call ends (TEAM_CALLS.md, "The call in
  // the chat") and announced as a `team_message`: the list and the open
  // thread read again at once, not at their next poll.
  it('reads the team chat again on a team_message of this workspace only', async () => {
    const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
    const qc = new QueryClient();
    const invalidate = vi.spyOn(qc, 'invalidateQueries');
    render(
      <QueryClientProvider client={qc}>
        <I18nProvider initialLocale="en" initialTranslations={en}>
          <TeamCallProvider workspaceId="ws-1" userId="me">
            <Probe />
          </TeamCallProvider>
        </I18nProvider>
      </QueryClientProvider>,
    );
    await waitFor(() => expect(h.channels.has(CHANNEL)).toBe(true));
    act(() => {
      h.channels.get(CHANNEL)!.onEvent?.({ kind: 'team_message', workspace_id: 'ws-2', message_id: 'm0', sender_id: 'peer-1', recipient_id: 'me' });
    });
    expect(invalidate).not.toHaveBeenCalled();
    act(() => {
      h.channels.get(CHANNEL)!.onEvent?.({ kind: 'team_message', workspace_id: 'ws-1', message_id: 'm1', sender_id: 'peer-1', recipient_id: 'me' });
    });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['team-chat', 'colleagues', 'ws-1'] });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['team-chat', 'thread', 'ws-1'] });
    // Nothing rings or is read from the calls API for it.
    expect(h.requests).toHaveLength(0);
    expect(sound.startRingtone).not.toHaveBeenCalled();
    // What was written while the connection was down is read when it is back.
    invalidate.mockClear();
    act(() => { h.channels.get(CHANNEL)!.onStatus?.('open'); });
    expect(invalidate).not.toHaveBeenCalled();
    act(() => { h.channels.get(CHANNEL)!.onStatus?.('error'); h.channels.get(CHANNEL)!.onStatus?.('open'); });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['team-chat', 'colleagues', 'ws-1'] });
  });

  it('is harmless in a shell without a query client', async () => {
    mount();
    await waitFor(() => expect(h.channels.has(CHANNEL)).toBe(true));
    expect(() => act(() => {
      h.channels.get(CHANNEL)!.onEvent?.({ kind: 'team_message', workspace_id: 'ws-1', message_id: 'm1', sender_id: 'peer-1', recipient_id: 'me' });
    })).not.toThrow();
    expect(h.requests).toHaveLength(0);
  });
});
