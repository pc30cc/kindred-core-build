/**
 * A screen shown in a call of the chat, in the operator's panel: the Inbox's
 * call card, the floating window and its minimised pill are one call, so a
 * share goes on whichever of them shows it; the bar that says so, with its
 * button, stands over every page. The visitor's screen has a place of its own
 * beside the people. A call whose token says nothing of a screen has no word
 * of it. Real provider, hook and clients; the room and the server are fakes.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { ScreenShareView } from '../../../shared/callScreenShare';

vi.mock('livekit-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('livekit-client')>()),
  Room: (await import('./fakeShareRoom')).FakeShareRoom,
}));
const h = vi.hoisted(() => ({ user: { id: 'me' }, toast: vi.fn() }));
vi.mock('@/lib/apiBase', () => ({ API_BASE: '' }));
vi.mock('@/features/auth/AuthContext', () => ({ useAuth: () => ({ user: h.user }) }));
vi.mock('@/hooks/use-toast', () => ({ toast: h.toast, useToast: () => ({ toasts: [] }) }));
vi.mock('@/hooks/useLocalMediaPreview', () => ({ useLocalMediaPreview: () => ({ stream: null, state: 'idle' }) }));
vi.mock('@/features/calls/callSound', () => ({ startRingback: () => undefined, stopRingback: () => undefined }));
vi.mock('@/hooks/useWorkspace', () => ({ useWorkspacePath: () => (path: string) => path }));
vi.mock('@/themes/usePanelTheme', () => ({ usePanelTheme: () => ({ theme: 'default' }) }));
vi.mock('@/hooks/useEntitlements', () => ({
  usePlanAccess: () => ({ status: 'ready', module: () => true, channel: () => true, limit: () => -1 }),
}));

const { FakeShareRoom, ShownTrack, VISITOR, SEES, captureScreens, serve } = await import('./fakeShareRoom');
const { OperatorCallProvider, useOperatorCall } = await import('@/features/calls/OperatorCallContext');
const { FloatingOperatorCallWindow } = await import('@/features/calls/FloatingOperatorCallWindow');
const { SidebarCallCard } = await import('@/components/inbox/SidebarCallCard');
const { callLayer } = await import('@/features/calls/callLayer');
const { emitInvitationChanged } = await import('@/lib/call-invitations-events');
const { I18nProvider } = await import('@/i18n');
const { default: en } = await import('@/i18n/locales/en');
const { default: fa } = await import('@/i18n/locales/fa');
const { default: tr } = await import('@/i18n/locales/tr');

const S = en.callShare;
const FREE: ScreenShareView = { holder: null, mine: false, blocked: null };
const MINE: ScreenShareView = { holder: 'operator', mine: true, blocked: null };
const INVITATION = {
  id: 'inv-1', workspace_id: 'ws-1', conversation_id: 'conv-1', channel: 'video', status: 'pending', created_by_user_id: 'me',
  expires_at: '2026-12-27T11:00:00Z', call_session_id: null,
};
let channel: 'audio' | 'video';
/** `screen_share` of the token's answer; undefined: the key is not there. */
let view: ScreenShareView | undefined;
/** What the server has now. */
let shared: ScreenShareView;
let end: () => Promise<{ status?: number; body: unknown } | Error>;
let server: ReturnType<typeof serve>;
let restore: () => void;

let api: ReturnType<typeof useOperatorCall>;
function Probe() { api = useOperatorCall(); return null; }
const words = { en, fa, tr } as const;
function Panel({ open, locale = 'en' }: { open: string | null; locale?: keyof typeof words }) {
  return (
    <QueryClientProvider client={client}>
      <I18nProvider initialLocale={locale} initialTranslations={words[locale] as typeof en}>
        <MemoryRouter initialEntries={['/acme/inbox']}>
          <OperatorCallProvider>
            <Probe />
            {open && <SidebarCallCard workspaceId="ws-1" conversationId={open} contactName="Sara" />}
            <Routes><Route path="/:slug/*" element={<FloatingOperatorCallWindow />} /></Routes>
          </OperatorCallProvider>
        </MemoryRouter>
      </I18nProvider>
    </QueryClientProvider>
  );
}
const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
const settle = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const room = () => FakeShareRoom.last;
const at = (name: string) => [...document.querySelectorAll<HTMLElement>(`[data-screen-share-${name}]`)];
const one = (name: string) => { const all = at(name); expect(all).toHaveLength(1); return all[0]; };
const press = (el: HTMLElement) => act(async () => { fireEvent.click(el); });
const bar = () => at('live')[0] ?? null;
const inWindow = () => screen.queryByRole('dialog');

/** An invitation that the visitor accepted; both are in the call. */
async function inCall(locale: keyof typeof words = 'en', attributes?: Record<string, string>) {
  const page = render(<Panel open="conv-1" locale={locale} />);
  await act(async () => { await api.sendInvite({ workspaceId: 'ws-1', conversationId: 'conv-1', contactName: 'Sara', channel, ttlSeconds: 60 }); });
  await act(async () => {
    emitInvitationChanged({ workspace_id: 'ws-1', conversation_id: 'conv-1', invitation_id: 'inv-1', status: 'joined', channel });
  });
  await settle();
  expect(api.surface.phase).toBe('connected');
  let visitor!: ReturnType<ReturnType<typeof room>['join']>;
  act(() => { visitor = attributes ? room().join(VISITOR, attributes) : room().join(VISITOR); });
  return { page, visitor };
}
/** ... and this side shows a window of its own. */
async function sharing() {
  const now = await inCall();
  const track = new ShownTrack('TR_mine');
  room().picker = async () => [track];
  await press(one('start'));
  await act(async () => { room().allow(true); });
  await settle();
  expect(bar()).not.toBeNull();
  return { ...now, track };
}

vi.setConfig({ testTimeout: 40_000, hookTimeout: 40_000 });
beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-27T10:00:00Z') });
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(async () => undefined);
  restore = captureScreens();
  FakeShareRoom.made = [];
  window.sessionStorage.clear();
  channel = 'video';
  view = FREE;
  shared = FREE;
  end = async () => ({ body: { ended_by: 'operator', end_reason: 'operator_ended', duration_seconds: 5, ended_at: '2026-12-27T10:00:00Z' } });
  const invitation = (over: object = {}) => ({ body: { invitation: { ...INVITATION, channel, ...over } } });
  server = serve([
    ['POST', /^\/api\/call-invitations$/, () => invitation()],
    ['GET', /^\/api\/call-invitations\/inv-1$/, () => invitation({ status: 'joined', call_session_id: 'call-1' })],
    ['GET', /^\/api\/call-invitations/, () => ({ body: { invitations: [] } })],
    ['POST', /^\/api\/calls\/call-1\/token$/, () => ({ body: {
      token: 'tok', ws_url: 'wss://lk.test', turn: { urls: [] }, ice_policy: 'all', ...(view ? { screen_share: view } : {}),
    } })],
    ['GET', /^\/api\/calls\/call-1\/state$/, () => ({ body: { session: { id: 'call-1', state: 'active' } } })],
    ['GET', /^\/api\/calls\/call-1\/screen-share$/, () => ({ body: { screen_share: shared } })],
    ['POST', /^\/api\/calls\/call-1\/screen-share$/, () => ({ body: { screen_share: shared = MINE } })],
    ['POST', /^\/api\/calls\/call-1\/screen-share\/stop$/, () => ({ body: { screen_share: shared = FREE } })],
    ['POST', /^\/api\/calls\/call-1\/end$/, () => end()],
  ]);
});
afterEach(async () => {
  cleanup();
  await vi.advanceTimersByTimeAsync(0);
  client.clear();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  restore();
});

describe('a chat call whose answer says nothing of a screen', () => {
  it('has no word of it, in the card or in the window, and asks for nothing', async () => {
    view = undefined;
    const { page } = await inCall();
    expect(document.body.innerHTML).not.toMatch(/data-screen-share/);
    page.rerender(<Panel open="conv-2" />);
    expect(inWindow()).not.toBeNull();
    expect(document.body.innerHTML).not.toMatch(/data-screen-share/);
    await settle(60_000);
    expect(server.of('GET', /screen-share/)).toEqual([]);
    expect(room().localParticipant.createScreenTracks).not.toHaveBeenCalled();
  });
});

describe('a chat call that may show a screen', () => {
  it.each([[true, { view: true, start: true }], [false, { view: true, start: false }]])('the token is asked for with what this browser can do (a picker: %s)', async (picker, ability) => {
    restore();
    restore = captureScreens(picker);
    await inCall();
    expect(server.of('POST', /\/token$/).map((a) => a.body)).toEqual([{ screen_share: ability }]);
    // Without a picker there is no button that cannot work; the visitor's can still be asked for.
    expect(at('start')).toHaveLength(picker ? 1 : 0);
    expect(at('ask')).toHaveLength(1);
  });

  it('is shown after one click, with what others will see said beside it, and no second question', async () => {
    const { page } = await inCall();
    expect(one('start').getAttribute('aria-label')).toBe(S.start);
    expect(one('warn').textContent).toBe(S.warn);
    await press(one('start'));
    expect(room().localParticipant.createScreenTracks).toHaveBeenCalledTimes(1);
    expect(server.of('POST', /\/screen-share$/).map((a) => a.body)).toEqual([{ sid: 'PA_me' }]);
    expect(one('said').textContent).toBe(S.starting);
    expect(bar()).toBeNull();
    await act(async () => { room().allow(true); });
    await settle();
    expect(room().localParticipant.publishTrack).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ source: 'screen_share', simulcast: false }));
    // To see in the bar, and heard from the line that said "Starting" too.
    expect([one('said').textContent, one('said').getAttribute('role'), one('said').classList.contains('sr-only')]).toEqual([S.live, 'status', true]);
    // This side's camera is as it was, and is the picture of this side.
    expect(room().camera.mediaStreamTrack.readyState).toBe('live');
    expect(api.live).toMatchObject({ cameraEnabled: true, localVideoTrack: room().camera });
    page.rerender(<Panel open="conv-2" />);
    expect([...room().camera.shownIn].filter((el) => el.isConnected)).toHaveLength(1);
  });

  it('goes on in another conversation, made small and opened again, and one click ends it from anywhere', async () => {
    const { page, track } = await sharing();
    const live = () => {
      expect(track.mediaStreamTrack.readyState).toBe('live');
      const is = bar()!;
      expect(callLayer().contains(is)).toBe(true);
      expect(is.hasAttribute('data-call-surface')).toBe(true);
      expect(is.getAttribute('aria-label')).toBe(S.live);
      return within(is).getByRole('button', { name: S.stop });
    };
    live();
    // A window or a tab is seen here too, small; it is never the call's own picture of a person.
    expect([...track.shownIn].filter((el) => el.isConnected)).toHaveLength(1);
    expect(one('preview').querySelector('video')!.className).toContain('object-contain');

    page.rerender(<Panel open="conv-2" />);
    expect(inWindow()).not.toBeNull();
    live();
    await press(screen.getByRole('button', { name: en.inbox['callSurface.minimizeAria'] }));
    expect(api.floatingMode).toBe('minimized');
    live();
    await press(screen.getByRole('button', { name: en.inbox['callSurface.expandAria'] }));
    page.rerender(<Panel open={null} />);
    await settle(60_000);
    const stop = live();
    expect(room().localParticipant.createScreenTracks).toHaveBeenCalledTimes(1);
    expect(FakeShareRoom.made).toHaveLength(1);

    await press(stop);
    expect(track.mediaStreamTrack.readyState).toBe('ended');
    expect(bar()).toBeNull();
    // Sent so that it goes out even while the page is on its way out.
    expect(server.of('POST', /\/screen-share\/stop$/)).toMatchObject([{ body: { sid: 'PA_me', reason: 'stopped' }, keepalive: true }]);
    expect(one('said').textContent).toBe(S.ended);
    expect(room().state).toBe('connected');
  });

  it('a hang-up ends it at once, although the server does not answer', async () => {
    const { track } = await sharing();
    end = () => new Promise(() => {});
    await act(async () => { void api.hangup(); });
    expect(track.mediaStreamTrack.readyState).toBe('ended');
    expect(bar()).toBeNull();
    expect(server.of('POST', /\/end$/)).toHaveLength(1);
    await settle(3_000);
    expect(api.surface.phase).toBe('idle');
    expect(document.body.innerHTML).not.toMatch(/data-screen-share/);
    // The next call starts without it.
    await settle(120_000);
    expect(room().localParticipant.createScreenTracks).toHaveBeenCalledTimes(1);
  });

  it('why it cannot be shown stands beside a button that says so too, and a press of it opens nothing', async () => {
    await inCall('en', {});
    const start = one('start');
    expect(start.getAttribute('aria-disabled')).toBe('true');
    const why = document.getElementById(start.getAttribute('aria-describedby')!)!;
    expect([why.textContent, why.classList.contains('sr-only')]).toEqual([S.why.viewer_cannot_show, false]);
    // Said once, although it stands in the way of both.
    expect(at('reason').map((el) => el.getAttribute('data-screen-share-reason'))).toEqual(['viewer_cannot_show']);
    await press(start);
    await press(one('ask'));
    expect(room().localParticipant.createScreenTracks).not.toHaveBeenCalled();
    expect(room().localParticipant.publishData).not.toHaveBeenCalled();
    expect(server.of('POST', /screen-share/)).toEqual([]);
  });

  it.each(['fa', 'tr'] as const)('in %s', async (locale) => {
    await inCall(locale);
    const T = words[locale].callShare;
    expect(one('start').getAttribute('aria-label')).toBe(T.start);
    expect(one('ask').getAttribute('aria-label')).toBe(T.ask);
    expect(one('warn').textContent).toBe(T.warn);
  });
});

describe('the visitor\'s screen in a chat call', () => {
  it.each(['video', 'audio'] as const)('of a %s call has its own place, in the card and in the window, and their sound goes on', async (kind) => {
    channel = kind;
    const { page, visitor } = await inCall();
    let voice!: InstanceType<typeof ShownTrack>;
    let camera: InstanceType<typeof ShownTrack> | null = null;
    act(() => {
      voice = room().shows(visitor, 'microphone');
      if (kind === 'video') camera = room().shows(visitor, 'camera');
    });
    let theirs!: InstanceType<typeof ShownTrack>;
    const checks = (where: () => HTMLElement) => {
      const shown = one('view');
      expect(where().contains(shown)).toBe(true);
      expect(shown.getAttribute('data-screen-share-view')).toBe('visitor');
      expect(shown.getAttribute('aria-label')).toBe(S.viewing);
      const picture = shown.querySelector('video')!;
      expect(theirs.shownIn).toEqual(new Set([picture]));
      // Whole, and never what a camera wears: those are mirrored and cut (src/index.css).
      expect(picture.className).toContain('object-contain');
      expect(picture.className).not.toMatch(/call-video|scale|object-cover/);
      expect(picture.hasAttribute('data-remote-video') || picture.hasAttribute('data-call-video')).toBe(false);
      expect(picture.muted).toBe(true);
      // The person stays: heard, and seen where there is a camera.
      expect([...voice.shownIn].filter((el) => el.isConnected)).toHaveLength(1);
      if (camera) expect([...camera.shownIn].some((el) => el.isConnected && el.hasAttribute('data-remote-video'))).toBe(true);
    };
    const heardIn = () => [...voice.shownIn].find((el) => el.isConnected);
    let before = heardIn();
    act(() => { theirs = room().shows(visitor, 'screen_share'); });
    checks(() => document.body);
    expect(heardIn()).toBe(before);
    page.rerender(<Panel open="conv-2" />);
    checks(() => inWindow()!);
    before = heardIn();
    act(() => { room().hides(visitor, theirs); });
    expect(at('view')).toEqual([]);
    expect(heardIn()).toBe(before);
    act(() => { theirs = room().shows(visitor, 'screen_share', new ShownTrack('TR_again')); });
    checks(() => inWindow()!);
    expect(heardIn()).toBe(before);
    // Nobody else can show one meanwhile. The button says so; a line would only take room from the screen, which is there to see.
    const start = one('start');
    expect([start.getAttribute('aria-disabled'), start.title]).toEqual(['true', S.why.screen_share_busy]);
    const why = document.getElementById(start.getAttribute('aria-describedby')!)!;
    expect([why.textContent, why.classList.contains('sr-only')]).toEqual([S.why.screen_share_busy, true]);
    expect(at('ask')).toEqual([]);
  });

  it('one the server knows of and nobody here sees is said on a line', async () => {
    view = shared = { holder: 'visitor', mine: false, blocked: 'screen_share_busy' };
    await inCall();
    expect(at('view')).toEqual([]);
    for (const name of ['start', 'ask']) {
      const why = document.getElementById(one(name).getAttribute('aria-describedby')!)!;
      expect([why.textContent, why.classList.contains('sr-only')]).toEqual([S.why.screen_share_busy, false]);
    }
  });

  it('is asked for with a question, answered by them alone, and can be ended from here', async () => {
    const { visitor } = await inCall();
    await press(one('ask'));
    const [bytes, how] = room().localParticipant.publishData.mock.calls[0] as unknown as [Uint8Array, unknown];
    expect([JSON.parse(new TextDecoder().decode(bytes)), how]).toEqual([{ v: 1, t: 'ask' }, { reliable: true, topic: 'screen_share' }]);
    expect(one('said').textContent).toBe(S.waiting);
    expect(room().localParticipant.createScreenTracks).not.toHaveBeenCalled();
    act(() => { room().says(visitor, '{"v":1,"t":"no"}'); });
    expect(one('said').textContent).toBe(S.declined);
    await settle(10_000);
    let theirs!: InstanceType<typeof ShownTrack>;
    act(() => { theirs = room().shows(visitor, 'screen_share'); });
    await press(within(one('view')).getByRole('button', { name: S.end }));
    expect(server.of('POST', /\/screen-share\/stop$/).map((a) => a.body)).toEqual([{ sid: 'PA_me', reason: 'stopped' }]);
    act(() => { room().hides(visitor, theirs); });
    expect(at('view')).toEqual([]);
  });

  it('cannot be asked of a phone, which is said; one\'s own can be shown to it', async () => {
    await inCall('en', SEES);
    expect(one('ask').getAttribute('aria-disabled')).toBe('true');
    expect(one('reason').textContent).toBe(S.why.visitor_browser);
    expect(one('start').hasAttribute('aria-disabled')).toBe(false);
  });
});
