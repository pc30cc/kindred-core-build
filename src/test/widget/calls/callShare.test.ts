/**
 * A screen shown in the chat's call (docs/visitor-widget/P7.md §7.1, §7.3):
 * what Core does for the lazy runtime-share.js, with the SHIPPED chat in each
 * template and the SHIPPED module on one page (callPage.ts):
 *
 *  - it is asked for when an invitation is on screen, and the join says what
 *    this browser can do; the call shares only when the join's answer says so;
 *  - its picture stands in the call at both sizes, through every repaint, and
 *    the call's own screen gives it its room; its buttons are its own on the
 *    small card too;
 *  - the line that says the visitor's own screen is shown stays where the
 *    chat is small or closed, with Stop; the chat's menu has the same;
 *  - the server is asked by the invitation's own routes, also as the page goes;
 *  - it ends with the call, and nothing of it is left.
 *
 * The room and the devices are fakes: what the module does with them is its
 * own suite's (src/test/widget/share), what the call engine makes of a screen
 * callSources.test.ts's.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RoomEvent } from 'livekit-client';
import { click, flush, win, type ApiAnswer, type Dict } from '../coreFeaturesHarness';
import { CALL_WORDS } from '../../../../shared/widgetCallWords';
import { TEMPLATES, aSecond, callsConfig, chatPage, fakeEngine, invitation, invited, resetPage, sheets, speak, speaking, type Page, type Template } from './callPage';

const W = CALL_WORDS.en;
const FREE = { holder: null, mine: false, blocked: null };
/** Whose call it is, as every request of an invitation says it. */
const WHO = { workspace_id: 'ws-test', visitor_id: 'v-1', session_id: 's-1' };
const MEDIA = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');

/** A browser that can show a screen, or one that cannot (a phone). */
const browser = (shows: boolean) => Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: shows ? { getDisplayMedia() {} } : {} });
/** Every element told to play, in order (jsdom plays nothing). */
let played: HTMLMediaElement[] = [];
beforeEach(() => {
  vi.useRealTimers();
  resetPage();
  browser(true);
  played = [];
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(function (this: HTMLMediaElement) { played.push(this); return Promise.resolve(); });
});
let leave: (() => void) | null = null;
afterEach(() => {
  leave?.();
  leave = null;
  resetPage();
  vi.restoreAllMocks();
  if (MEDIA) Object.defineProperty(navigator, 'mediaDevices', MEDIA); else delete (navigator as unknown as Dict).mediaDevices;
});

type On = Record<string, (payload: unknown) => void>;
interface Captured { stop: ReturnType<typeof vi.fn>; closed: boolean }

/** The call's room as LiveKit gives it: the visitor, who picks `picks` in the browser's question, and an operator who can see a share. */
function fakeRoom(picks = 'monitor') {
  const heard = new Map<string, Set<(...a: unknown[]) => void>>();
  const captured: Captured[] = [];
  const lp = {
    sid: 'PA_visitor', permissions: { canPublishSources: [1, 2] },
    createScreenTracks: vi.fn(async (_asked: Dict) => {
      const track = {
        closed: false, stop: vi.fn(() => { track.closed = true; }), attach() {}, detach() {},
        mediaStreamTrack: { readyState: 'live', addEventListener() {}, getSettings: () => ({ displaySurface: picks }) },
      };
      captured.push(track);
      return [track];
    }),
    publishTrack: vi.fn(async () => ({})), unpublishTrack: vi.fn(async () => undefined), publishData: vi.fn(async () => undefined),
  };
  const room = {
    localParticipant: lp, isRecording: false,
    remoteParticipants: new Map([['op', { identity: 'operator:a1b2', attributes: { share_view: '1' }, trackPublications: new Map() }]]),
    on(event: string, fn: () => void) { if (!heard.has(event)) heard.set(event, new Set()); heard.get(event)!.add(fn); return room; },
    off(event: string, fn: () => void) { heard.get(event)?.delete(fn); return room; },
  };
  const emit = (event: keyof typeof RoomEvent, ...args: unknown[]) => [...(heard.get(RoomEvent[event]) ?? [])].forEach((fn) => fn(...args));
  const screen = { source: 'screen_share', kind: 'video', attach: vi.fn((v: HTMLElement) => { v.setAttribute('data-plays', 'screen'); }), detach: vi.fn() };
  return {
    room, lp, captured, emit, screen,
    listeners: () => [...heard.values()].reduce((n, set) => n + set.size, 0),
    /** The room service gives the right to publish a screen, as after a granted claim. */
    permit() { lp.permissions = { canPublishSources: [1, 2, 3] }; emit('ParticipantPermissionsChanged', {}, lp); },
  };
}
type Room = ReturnType<typeof fakeRoom>;

interface Joined { page: Page; on: On; room: Room; engine: Dict; share: Array<{ what: string; query: string; body: Dict | null; keepalive: boolean }>; join: Dict | undefined }
/** A visitor in the chat's call, joined from the invitation in the thread. */
async function joined(template: Template, opts: {
  /** `screen_share` of the join's answer; null: this call shares nothing. */
  view?: Dict | null; channel?: 'audio' | 'video'; picks?: string; server?: (what: string, body: Dict | null) => ApiAnswer | Promise<ApiAnswer> | undefined; page?: Parameters<typeof chatPage>[1];
  /** Between the press on Join and the call. */
  pressed?: (page: Page) => Promise<void>;
} = {}): Promise<Joined> {
  const { view = FREE, channel = 'video', server } = opts;
  const room = fakeRoom(opts.picks);
  const share: Joined['share'] = [];
  // (As the server: a join that says nothing of a screen is answered nothing of it.)
  const call = invited(channel, (join) => (view && join.screen_share ? { screen_share: view } : {}));
  const page = await chatPage(template, {
    calls_: callsConfig({ share: true }), ...call, ...opts.page,
    api: (url, init) => {
      const at = /\/api\/widget\/call-invitations\/[^/]+\/screen-share[^?]*/.exec(url);
      if (!at) return opts.page?.api?.(url, init) ?? call.api(url, init);
      const what = `${init?.method || 'GET'} ${at[0].replace('/api/widget/call-invitations/', '')}`;
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) as Dict : null;
      share.push({ what, query: url.split('?')[1] || '', body, keepalive: !!init?.keepalive });
      return server?.(what, body) ?? { body: { screen_share: FREE } };
    },
  });
  const on = fakeEngine();
  const engine = (win.__gs_call as Dict).engine as Dict;
  engine.media = () => ({ sdk: { RoomEvent }, room: room.room });
  leave = () => page.runtime.__test.callSurface({ phase: 'idle' });
  win.__gs_identity = { visitorId: WHO.visitor_id, sessionId: WHO.session_id };
  click(page.q('[data-ci-action="join"][data-ci-id="inv-1"]'));
  await opts.pressed?.(page);
  await vi.waitFor(() => expect(page.q('[data-call-surface]')).toBeTruthy(), { timeout: 4500 });
  await flush(3);
  on.state('connected');
  await flush(3);
  return { page, on, room, engine, share, join: page.posts.find((p) => p.url.includes('/call-invitations/inv-1/join'))?.body };
}
const surface = (page: Page) => page.q('[data-call-host] [data-call-surface]')!;
const node = (page: Page) => page.q('[data-call-host] [data-gs-share]');
const bar = (page: Page) => page.shadow.querySelector<HTMLElement>('[data-gs-share-bar]');
const start = (page: Page) => page.q<HTMLButtonElement>('[data-gs-share] [data-share-start]')!;
const inPlace = (page: Page) => node(page)?.nextElementSibling === page.q('[data-call-host] [data-call-controls]');
const shown = (page: Page) => surface(page).classList.contains('gs-shows');
const shareItem = (page: Page) => page.menu().find((i) => i.id === 'share');

it.each(['comes', 'fails', 'never comes'] as const)('Join pressed before Core\'s part for calls is in, and it %s: the join waits for it, 3 s at most', async (then) => {
  const { join } = await joined('t1', {
    page: { coreParts: 'hold' },
    pressed: async (page) => {
      await flush(20);
      expect(page.posts.some((p) => p.url.endsWith('/join'))).toBe(false);
      if (then === 'comes') { page.releaseParts('calls'); await flush(5); sheets(page); }
      if (then === 'fails') page.failParts();
    },
  });
  expect(join!.screen_share).toEqual(then === 'comes' ? { view: true, start: true } : undefined);
}, 15_000);

describe.each(TEMPLATES)('%s', (template) => {
  it.each(['video', 'audio'] as const)('the operator\'s screen stands in the %s call, at both sizes and through every repaint', async (channel) => {
    const { page, on, room, join } = await joined(template, { channel });
    expect(join!.screen_share, 'what this browser can do goes with the join').toEqual({ view: true, start: true });
    const own = node(page)!;
    expect([inPlace(page), shown(page)]).toEqual([true, false]);
    expect(getComputedStyle(own).display).not.toBe('none');

    room.emit('TrackSubscribed', room.screen, {}, {});
    expect([shown(page), own.getAttribute('data-shown')]).toEqual([true, 'theirs']);
    const video = own.querySelector<HTMLVideoElement>('[data-share-video]')!;
    expect(video.dataset.plays).toBe('screen');

    // The microphone and the camera repaint the call from nothing; the picture is the same element, playing on.
    for (const paint of [() => on.micEnabled(true), () => on.cameraEnabled(true), () => on.state('reconnecting'), () => on.state('connected')]) {
      const before = surface(page);
      played = [];
      paint();
      expect(surface(page), 'painted anew').not.toBe(before);
      expect([node(page), node(page)!.querySelector('[data-share-video]'), inPlace(page), shown(page)]).toEqual([own, video, true, true]);
      expect(played, 'taken out of the page it stopped').toContain(video);
    }

    // Small, only the picture is left; a press on the card is still the way back.
    page.runtime.__test.callSurface({ minimized: true });
    expect([own.hasAttribute('data-mini'), shown(page), inPlace(page)]).toEqual([true, true, true]);
    expect(Array.from(own.querySelectorAll('button')).every((b) => b.hidden)).toBe(true);
    click(video);
    expect([page.q('[data-call-host]')!.classList.contains('is-mini'), own.hasAttribute('data-mini')]).toEqual([false, false]);

    room.emit('TrackUnsubscribed', room.screen, {}, {});
    expect([shown(page), inPlace(page)]).toEqual([false, true]);

    // The call ends: nothing of it is left, and the chat is as it was.
    on.state('disconnected');
    expect([node(page), bar(page), room.listeners()]).toEqual([null, null, 0]);
    expect(page.q('[data-call-host] [data-call-action="close"]')).toBeTruthy();
    click(page.q('[data-call-host] [data-call-action="close"]'));
    expect(page.q('[data-chat-messages]')!.isConnected).toBe(true);
  });

  it('the visitor\'s own: shown inside the click, said outside the panel while it is small or closed, stopped from there', async () => {
    const { page, room, share } = await joined(template);
    expect(start(page).textContent).toBe(W.share);
    expect(shareItem(page)).toMatchObject({ order: 65, label: W.share, disabled: false });

    click(start(page));
    expect(room.lp.createScreenTracks, 'the browser\'s picker needs the click').toHaveBeenCalledTimes(1);
    await flush(3);
    expect(share).toEqual([{ what: 'POST inv-1/screen-share', query: '', body: { ...WHO, sid: 'PA_visitor' }, keepalive: false }]);
    expect(bar(page)!.hidden, 'nothing is shown yet').toBe(true);
    room.permit();
    await flush(3);
    expect(room.lp.publishTrack).toHaveBeenCalledTimes(1);
    expect([bar(page)!.hidden, bar(page)!.querySelector('[data-share-line]')!.textContent]).toEqual([false, W.live]);
    expect(page.panel.contains(bar(page)), 'not in the panel, which can be closed').toBe(false);
    expect(shareItem(page)).toMatchObject({ label: W.stop, disabled: false });
    page.runtime.__test.callSurface({ minimized: true });
    page.runtime.close();
    expect([bar(page)!.hidden, bar(page)!.isConnected]).toEqual([false, true]);

    click(bar(page)!.querySelector('[data-share-stop]'));
    expect([room.captured[0].closed, bar(page)!.hidden]).toEqual([true, true]);
    await flush(3);
    expect(share[1]).toEqual({ what: 'POST inv-1/screen-share/stop', query: '', body: { ...WHO, sid: 'PA_visitor', reason: 'stopped' }, keepalive: false });
    expect(shareItem(page)).toMatchObject({ label: W.share });
  });
});

describe('what the call shares is what the join\'s answer says', () => {
  const plain = (page: Page) => expect([node(page), bar(page), shareItem(page)]).toEqual([null, null, undefined]);

  it('a call that may not share: no control, no picture', async () => {
    const { page, room, join } = await joined('default', { view: null });
    expect(join!.screen_share).toBeTruthy();
    plain(page);
    room.emit('TrackSubscribed', room.screen, {}, {});
    expect(shown(page)).toBe(false);
  });

  it('the feature off: the join is as it always was, and nothing is asked for', async () => {
    const { page, join } = await joined('default', { page: { calls_: null } });
    expect(Object.keys(join!)).not.toContain('screen_share');
    plain(page);
    expect(page.scripts.filter((s) => /runtime-share/.test(s))).toEqual([]);
    expect(page.shadow.querySelector('[data-gs-call-style]')).toBeNull();
  });

  it.each([
    ['did not come', { share: 'fail' as const }, 'default'],
    ['broke', { share: () => { win.__gs_mod_share = { v: 1, ability: () => ({ view: true, start: true }), create() { throw new Error('broken'); } }; } }, 't1'],
    ['is another version', { share: () => { win.__gs_mod_share = { v: 2, ability: () => ({}), create() {} }; } }, 't2'],
  ] as const)('a module that %s takes nothing from the call', async (_what, how, template) => {
    const { page } = await joined(template, { page: how });
    plain(page);
    expect(surface(page).getAttribute('data-phase')).toBe('connected');
  });

  it('one that is not in within three seconds is not waited for: the join says nothing of it, and this call shares nothing', async () => {
    const { page, room, join, on } = await joined('default', { page: { holdSheets: true } });
    expect(Object.keys(join!)).not.toContain('screen_share');
    plain(page);
    sheets(page);
    await flush(5);
    room.emit('TrackSubscribed', room.screen, {}, {});
    on.micEnabled(true);
    plain(page);
  });

  it('a phone sees the operator\'s screen and has no way to show its own', async () => {
    browser(false);
    const { page, room, join } = await joined('default');
    expect(join!.screen_share).toEqual({ view: true, start: false });
    expect(shareItem(page)).toBeUndefined();
    expect(start(page)?.hidden ?? true).toBe(true);
    room.emit('TrackSubscribed', room.screen, {}, {});
    expect(shown(page)).toBe(true);
    expect(shareItem(page)).toBeUndefined();
  });

  it('blocked by the server\'s word: the menu says why, and a press starts nothing', async () => {
    const { page, room, share } = await joined('default', { view: { ...FREE, blocked: 'call_recording' }, server: () => ({ body: { screen_share: { ...FREE, blocked: 'call_recording' } } }) });
    expect(shareItem(page)).toMatchObject({ label: W.share, disabled: true, hint: W.call_recording });
    shareItem(page)!.run();
    await flush(3);
    expect(room.lp.createScreenTracks).not.toHaveBeenCalled();
    expect(share.map((s) => s.what)).toEqual(['GET inv-1/screen-share']);
    expect(Object.fromEntries(new URLSearchParams(share[0].query))).toEqual(WHO);
  });
});

describe('the page and the call it lives in', () => {
  const sharing = async (opts: Parameters<typeof joined>[1] = {}) => {
    const c = await joined('default', opts);
    click(start(c.page));
    await flush(3);
    c.room.permit();
    await flush(3);
    expect(bar(c.page)!.hidden).toBe(false);
    c.share.length = 0;
    return c;
  };

  it('its buttons on the small card are its own: they do not open the call', async () => {
    const { page, room } = await joined('default');
    room.emit('TrackSubscribed', room.screen, {}, {});
    page.runtime.__test.callSurface({ minimized: true });
    const pressed = document.createElement('button');
    node(page)!.appendChild(pressed);
    click(pressed);
    expect(page.q('[data-call-host]')!.classList.contains('is-mini')).toBe(true);
  });

  it('their own window is a small picture for them: the call\'s own screen keeps its room, and the operator\'s screen takes it', async () => {
    const { page, room } = await sharing({ picks: 'window' });
    expect([node(page)!.getAttribute('data-shown'), node(page)!.querySelector<HTMLElement>('[data-share-preview]')!.hidden, shown(page)]).toEqual(['preview', false, false]);
    click(node(page)!.querySelector('[data-share-stop]'));
    await flush(3);
    room.emit('TrackSubscribed', room.screen, {}, {});
    expect([node(page)!.getAttribute('data-shown'), node(page)!.querySelector<HTMLElement>('[data-share-preview]')!.hidden, shown(page)]).toEqual(['theirs', true, true]);
  });

  it('hung up while sharing: the capture is over at once, and the server hears of it', async () => {
    const { page, room, share, engine, on } = await sharing();
    engine.disconnect = () => { room.emit('Disconnected'); on.state('disconnected'); };
    click(page.q('[data-call-action="hangup"]'));
    expect([room.captured[0].closed, bar(page), node(page)]).toEqual([true, null, null]);
    await flush(3);
    expect(share).toMatchObject([{ what: 'POST inv-1/screen-share/stop', body: { sid: 'PA_visitor', reason: 'interrupted' } }]);
    expect(room.listeners()).toBe(0);
  });

  it('the page goes, and the call engine leaves the room before the module hears of it: the stop outlives the page', async () => {
    const { page, room, share, on } = await sharing();
    const engine = () => { room.emit('Disconnected'); on.state('disconnected'); };
    window.addEventListener('pagehide', engine);
    try { window.dispatchEvent(new Event('pagehide')); } finally { window.removeEventListener('pagehide', engine); }
    expect(room.captured[0].closed).toBe(true);
    await flush(3);
    expect(share).toMatchObject([{ what: 'POST inv-1/screen-share/stop', keepalive: true }]);
    // The page comes back from the browser's cache: the ended call's is gone.
    window.dispatchEvent(new Event('pageshow'));
    expect([node(page), bar(page), room.listeners()]).toEqual([null, null, 0]);
  });

  it('the chat taken out of the page: no screen is shown on where nothing says so', async () => {
    const { page, room, share } = await sharing();
    (page.shadow.host as HTMLElement).remove();
    await aSecond();
    await aSecond();
    expect([room.captured[0].closed, room.listeners()]).toEqual([true, 0]);
    expect(share).toMatchObject([{ what: 'POST inv-1/screen-share/stop', body: { reason: 'stopped' } }]);
  });

  it('a second invitation joined over the call: the first one\'s share ends by its own route', async () => {
    const { page, room, share } = await sharing();
    const next = fakeRoom();
    ((win.__gs_call as Dict).engine as Dict).media = () => ({ sdk: { RoomEvent }, room: next.room });
    page.runtime.__test.callSurface({ minimized: true });
    page.emitMessages([invitation('inv-2')]);
    await flush(3);
    click(page.q('[data-ci-action="join"][data-ci-id="inv-2"]'));
    await flush(5);
    expect(room.captured[0].closed).toBe(true);
    expect(share.map((s) => s.what)).toEqual(['POST inv-1/screen-share/stop']);
    expect(room.listeners()).toBe(0);
  });

  it.each([
    ['no network', () => Promise.reject(new Error('offline')), W.failed],
    ['the server\'s own word', () => ({ status: 409, body: { code: 'screen_share_busy' } }), W.screen_share_busy],
    ['an answer that is not JSON', () => ({ raw: { ok: false, status: 502, clone() { return this; }, json: () => Promise.reject(new Error('html')) } }), W.failed],
  ] as Array<[string, () => ApiAnswer | Promise<ApiAnswer>, string]>)('a claim that fails (%s) closes the capture and says so', async (_what, answer, says) => {
    const { page, room } = await joined('default', { server: (what) => (what === 'POST inv-1/screen-share' ? answer() : undefined) });
    click(start(page));
    await flush(5);
    expect([room.captured[0].closed, bar(page)!.hidden]).toEqual([true, true]);
    expect(node(page)!.querySelector('[data-share-say]')!.textContent).toBe(says);
    expect(room.lp.publishTrack).not.toHaveBeenCalled();
  });

  it('the operator asks to see the screen: a line and two buttons over the page, and nothing starts by itself', async () => {
    const { page, room } = await joined('default');
    const ask = new TextEncoder().encode('{"v":1,"t":"ask"}');
    room.emit('DataReceived', ask, { identity: 'operator:a1b2' }, 0, 'screen_share');
    expect([bar(page)!.hidden, bar(page)!.dataset.mode, bar(page)!.querySelector('[data-share-line]')!.textContent]).toEqual([false, 'asked', W.asked]);
    expect(room.lp.createScreenTracks).not.toHaveBeenCalled();
    click(bar(page)!.querySelector('[data-share-accept]'));
    expect(room.lp.createScreenTracks).toHaveBeenCalledTimes(1);
  });

  it('speaks the language the visitor picks, menu too, and keeps sharing', async () => {
    const { page, room } = await sharing({ page: speaking((id) => ({ calls: callsConfig({ share: true }, id) })) });
    await speak(page, 'fa');
    const fa = CALL_WORDS.fa;
    expect(bar(page)!.querySelector('[data-share-line]')!.textContent).toBe(fa.live);
    expect([bar(page)!.dir, bar(page)!.lang, node(page)!.dir]).toEqual(['rtl', 'fa', 'rtl']);
    expect(shareItem(page)!.label).toBe(fa.stop);
    expect(room.captured[0].closed).toBe(false);
  });
});
