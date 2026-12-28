/**
 * A screen shown in a call of the call center's widget (docs/visitor-widget/
 * P7.md §7.1, §7.3): the SHIPPED engine and presentation with the SHIPPED
 * runtime-share.js, which this widget learns of from its bootstrap.
 *
 *  - without the two names in the bootstrap nothing is different: no file, no
 *    word in a request, no option of `fetch`;
 *  - with them the files come with the visitor's own call, the token waits
 *    for them three seconds at most, and says what this page can do only
 *    when both are in;
 *  - a camera and a screen are told apart by their source, whichever comes
 *    first, also where the operator's camera is hidden from the visitor;
 *  - the module's picture and buttons stand in whichever screen of the call
 *    is on show, its line over the page, and both go with the call: at the
 *    visitor's end, the operator's, in another tab, in a new call.
 *
 * What the module does by itself is its own suite's (src/test/widget/share).
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  callRoutes, closeCallWidgets, fakeApi, mountCallWidget, settle, widgetSource,
  type ApiAnswer, type ApiRequest, type Brand, type CallServerState, type Engine, type FakeLiveKitControls, type FakeRoom, type Locale, type Mounted,
} from './mountCallWidget';
import { shareServer, type ShareServer } from '../widget/share/shareServer';
import { CALL_WORDS } from '../../../shared/widgetCallWords';

const NOW = Date.parse('2026-12-20T07:30:00Z');
const FILE = '/widget/runtime-share.0123456789ab';
const NAMED = { share_script_url: `${FILE}.js`, share_style_url: `${FILE}.css` };
const HOST = 'https://app.example';

beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] }); });
afterEach(() => { closeCallWidgets(); vi.useRealTimers(); });
const wait = async (ms: number) => { await vi.advanceTimersByTimeAsync(ms); await settle(); };

type Dict = Record<string, unknown>;
interface Options {
  /** The bootstrap names the two files (default true). */
  named?: boolean | Dict;
  /** `screen_share` of the token's answer: worked out by the server (default), or null for a call that may not share. */
  view?: null;
  type?: 'audio' | 'video';
  lk?: Partial<FakeLiveKitControls>;
  locale?: Locale;
  bootstrap?: Dict;
  shipped?: Brand;
  /** Answers first. */
  more?: (req: ApiRequest) => ApiAnswer | Promise<ApiAnswer> | undefined;
  /** The page starts without a call. */
  idle?: boolean;
}
interface Page {
  m: Mounted;
  c: Engine & { preview: boolean; lkRoom: unknown; joinInfo: unknown; heldCall: unknown; setLocale(l: string): void };
  call: CallServerState;
  share: ShareServer;
  /** Every request, with its query and what `fetch` was told. */
  sent: Array<{ what: string; query: string; init: RequestInit & { keepalive?: boolean }; body: Dict | null; session: string | undefined }>;
  tokens(): Page['sent'];
  shares(): string[];
  /** The addresses of the scripts the page asked for, in order. */
  scripts(): string[];
  sheets(): string[];
  /** The file arrives (`false`: it does not). */
  script(source?: string | false): Promise<void>;
  sheet(ok?: boolean): Promise<void>;
  room(): FakeRoom;
  node(): HTMLElement | null;
  bar(): HTMLElement | null;
  press(hook: string): void;
}

/** A page on which the visitor's call `c1` is in progress (or, `idle`, that has none yet). */
async function page(o: Options = {}): Promise<Page> {
  const { named = true, type = 'audio', locale = 'en' } = o;
  const call: CallServerState = { state: o.idle ? 'queued' : 'active', type, name: 'Sara', agent: 'agent_1' };
  const share = shareServer({ room: () => (m.lk?.rooms.length ? m.lk.room() : null), says: () => ({}) });
  const sent: Page['sent'] = [];
  const api = fakeApi(callRoutes(call, (req) => {
    const own = o.more?.(req);
    if (own !== undefined) return own;
    if (req.path.endsWith('/calls/request')) return { body: { call_id: 'n1', session: 'N1', call_state: 'queued', queue_position: 1 } };
    const at = /\/calls\/[^/]+\/screen-share(\/stop)?$/.exec(req.path);
    if (at) {
      const a = share.answer(`${req.method} ${at[1] ?? ''}`.trim(), req.body ?? undefined);
      const asked = new URLSearchParams(sent[sent.length - 1].query).get('locale') as Locale;
      return { status: a.status, body: { ...(a.body as Dict), ...(req.method === 'GET' ? { words: CALL_WORDS[asked], language: asked } : {}) } };
    }
    if (req.path.endsWith('/join-token')) {
      return { body: {
        token: 'tok', provider: 'livekit', connect: { supported: true, server_url: 'wss://media.example', provider: 'livekit' },
        // (As the server: a client that says nothing of a screen is told nothing of one.)
        ...(o.view !== null && req.body?.screen_share ? { screen_share: share.view() } : {}),
      } };
    }
    return undefined;
  }));
  const m: Mounted = mountCallWidget({
    locale, now: NOW, liveKit: { picks: 'window', present: ['operator:a1'], ...o.lk }, shipped: o.shipped,
    // (jsdom plays nothing.)
    setup: (win) => { win.HTMLMediaElement.prototype.play = () => Promise.resolve(); },
    ...(o.shipped === 'respok' ? { edition: 'international' as const } : {}),
    fetch: (url, init = {}) => {
      const at = new URL(url);
      sent.push({
        what: `${init.method || 'GET'} ${at.pathname.replace('/api/call-widget', '')}`, query: at.search, init,
        body: typeof init.body === 'string' ? JSON.parse(init.body) as Dict : null, session: (init.headers as Record<string, string>)['x-cc-session'],
      });
      return api.fetch(url, init);
    },
    bootstrap: {
      ...(named ? { assets: named === true ? NAMED : named } : {}),
      ...(o.idle ? {} : { active_call: { call_id: 'c1', state: 'active', session: 'S1', call_type: type, created_at: new Date(NOW - 60_000).toISOString() } }),
      ...o.bootstrap,
    },
  });
  const links = () => m.qa<HTMLLinkElement & { onload: () => void; onerror: () => void }>('link').filter((l) => /runtime-share/.test(l.getAttribute('href')!));
  const nodes = () => [...m.win.document.head.querySelectorAll<HTMLScriptElement & { onload: () => void; onerror: () => void }>('script')];
  const p: Page = {
    m, c: m.ctrl as unknown as Page['c'], call, share, sent,
    tokens: () => sent.filter((r) => r.what.endsWith('/join-token')),
    shares: () => sent.filter((r) => r.what.includes('/screen-share')).map((r) => r.what),
    scripts: () => nodes().map((s) => s.getAttribute('src')!),
    sheets: () => links().map((l) => l.getAttribute('href')!),
    async script(source = widgetSource('../widget/runtime-share.js', o.shipped)) {
      const at = nodes()[nodes().length - 1];
      if (source === false) at.onerror(); else { m.win.eval(source); at.onload(); }
      await settle();
    },
    async sheet(ok = true) { const at = links()[0]; if (ok) at.onload(); else at.onerror(); await settle(); },
    room: () => m.lk!.room(),
    node: () => m.q('.gs-share'),
    bar: () => m.q('.gs-share-bar'),
    press(hook) {
      const b = m.qa<HTMLButtonElement>(`button[data-share-${hook}]`).find((el) => !el.closest('[hidden]'));
      if (!b) throw new Error(`no ${hook} to press`);
      b.click();
    },
  };
  // (Every stylesheet but the shown screen's own, which the test answers.)
  for (const l of m.qa<HTMLLinkElement & { onload: (() => void) | null }>('link')) if (!/runtime-share/.test(l.getAttribute('href')!)) l.onload?.();
  await settle();
  return p;
}
/** The same with both files in, and the visitor in the call's room. */
async function inCall(o: Options = {}): Promise<Page> {
  const p = await page(o);
  await p.script();
  await p.sheet();
  if (!p.m.lk!.rooms.length) throw new Error('not in the room');
  return p;
}
/** The same, showing their screen. */
async function sharing(o: Options = {}): Promise<Page> {
  const p = await inCall(o);
  p.press('start');
  await settle();
  if (p.node()!.getAttribute('data-mine') !== 'live') throw new Error(`not shown: ${p.node()!.textContent}`);
  return p;
}
const W = CALL_WORDS.en;
/** Whose screen of the panel the module's node stands in, and what comes right after it. */
const stands = (p: Page) => ({ screen: p.node()?.closest('.scr')?.getAttribute('data-screen') ?? null, on: p.node()?.closest('.scr') === p.m.screen(), before: (p.node()?.nextElementSibling as HTMLElement | null)?.className.split(' ')[0] ?? null });
const ONLY = (p: Page) => expect(p.m.qa('.gs-share, .gs-share-bar')).toHaveLength(2);

describe('a call center whose calls share nothing', () => {
  it('no file, no element, and the same requests to the byte', async () => {
    const p = await page({ named: false });
    await wait(6_000);
    expect(p.m.screenId()).toBe('voice');
    expect(p.scripts()).toEqual([]);
    expect(p.sheets()).toEqual([]);
    expect(p.m.q('.gs-share, .gs-share-bar')).toBeNull();
    expect(p.m.win).not.toHaveProperty('__gs_mod_share');
    const [token] = p.tokens();
    expect(token.init.body).toBeUndefined();
    expect(token.init.method).toBe('POST');
    expect(p.sent.every((r) => r.init.keepalive === undefined)).toBe(true);
    expect(p.shares()).toEqual([]);
    // Nothing of the room is listened to for it.
    p.m.click('[data-action="end"]');
    await settle();
    expect(p.sent.filter((r) => r.what.includes('share'))).toEqual([]);
  });
});

describe('its two files', () => {
  it('are asked for with the visitor\'s own call: not by a page view, an open panel or a callback form', async () => {
    const p = await page({ idle: true });
    p.m.open();
    (p.m.ctrl as unknown as Engine).openCallback();
    await settle();
    expect(p.scripts()).toEqual([]);
    p.c.reset();
    p.c.startCall('audio');
    p.c.submitCall();
    await settle();
    expect(p.scripts()).toEqual([`${HOST}${FILE}.js`]);
    expect(p.sheets()).toEqual([]);
    await p.script();
    // The stylesheet stands beside the widget's own, in its shadow root.
    expect(p.sheets()).toEqual([`${HOST}${FILE}.css`]);
    await wait(10_000);
    expect(p.scripts()).toHaveLength(1);
    expect(p.sheets()).toHaveLength(1);
  });

  it('the token waits for both, is asked for once, and says what this page can do', async () => {
    const p = await page();
    expect(p.tokens()).toEqual([]);
    await p.script();
    expect(p.tokens()).toEqual([]);
    await p.sheet();
    expect(p.tokens().map((t) => t.body)).toEqual([{ screen_share: { view: true, start: true } }]);
    await wait(6_000);
    expect(p.tokens()).toHaveLength(1);
    expect(p.m.lk!.rooms).toHaveLength(1);
  });

  it('asked for again while it waits, it is asked for once; one that did not come, again with the next poll', async () => {
    let fails = 1;
    const p = await page({ more: (req) => (req.path.endsWith('/join-token') && fails-- > 0 ? { status: 503, body: { error: 'later' } } : undefined) });
    const ask = (p.c as unknown as { requestJoinToken(): void });
    ask.requestJoinToken();
    ask.requestJoinToken();
    await p.script();
    await p.sheet();
    expect(p.tokens()).toHaveLength(1);
    expect(p.m.lk!.rooms).toHaveLength(0);
    await wait(5_000);
    expect(p.tokens().map((t) => t.body)).toEqual([{ screen_share: { view: true, start: true } }, { screen_share: { view: true, start: true } }]);
    expect(p.m.lk!.rooms).toHaveLength(1);
    expect(p.node()).not.toBeNull();
  });

  it('a phone says that it can only see one', async () => {
    const p = await inCall({ lk: { picks: undefined } });
    expect(p.tokens()[0].body).toEqual({ screen_share: { view: true, start: false } });
    expect(p.m.qa('button[data-share-start]').filter((b) => !b.closest('[hidden]'))).toEqual([]);
  });

  it('they are late: the call goes on without a word of them after three seconds', async () => {
    const p = await page();
    await wait(2_900);
    expect(p.tokens()).toEqual([]);
    await wait(200);
    expect(p.tokens().map((t) => t.init.body)).toEqual([undefined]);
    expect(p.m.screenId()).toBe('voice');
    await p.script();
    await p.sheet();
    await wait(5_000);
    // (The room was entered without it: nobody there was told of it.)
    expect(p.node()).toBeNull();
    expect(p.tokens()).toHaveLength(1);
  });

  it('a name this build no longer has: once more by the name every build has', async () => {
    const p = await page();
    await p.script(false);
    expect(p.scripts()).toEqual([`${HOST}${FILE}.js`, `${HOST}/widget/runtime-share.js`]);
    await p.script();
    await p.sheet(false);
    expect(p.sheets()).toEqual([`${HOST}/widget/runtime-share.css`]);
    await p.sheet();
    expect(p.tokens().map((t) => t.body)).toEqual([{ screen_share: { view: true, start: true } }]);
  });

  it.each([
    ['the script does not come', async (p: Page) => { await p.script(false); await p.script(false); }],
    ['the stylesheet does not come', async (p: Page) => { await p.script(); await p.sheet(false); await p.sheet(false); }],
    ['another file came by its name', async (p: Page) => { await p.script('window.other = 1;'); }],
  ])('%s: the token is asked for at once, without a word of it', async (_name, fail) => {
    const p = await page();
    await fail(p);
    expect(p.tokens().map((t) => t.init.body)).toEqual([undefined]);
    expect(p.m.screenId()).toBe('voice');
    expect(p.node()).toBeNull();
  });

  it('on the asset host the bootstrap names, as it is', async () => {
    const p = await page({ named: { share_script_url: `https://cdn.example${FILE}.js`, share_style_url: `https://cdn.example${FILE}.css` } });
    expect(p.scripts()).toEqual([`https://cdn.example${FILE}.js`]);
    await p.script();
    expect(p.sheets()).toEqual([`https://cdn.example${FILE}.css`]);
  });

  it('called off while the token waits: none is asked for', async () => {
    const p = await page();
    void p.c.cancelCall();
    await settle();
    await p.script();
    await p.sheet();
    await wait(5_000);
    expect(p.tokens()).toEqual([]);
    expect(p.m.lk!.rooms).toEqual([]);
  });

  it('the operator\'s preview of the widget asks for none', async () => {
    const p = await page({ idle: true });
    p.c.preview = true;
    p.c.startCall('audio');
    p.c.submitCall();
    await wait(3_000);
    expect(p.scripts()).toEqual([]);
  });
});

describe('in the call', () => {
  it('a server that says nothing of it (a call that may not share) leaves the call as it was', async () => {
    const p = await inCall({ view: null });
    expect(p.tokens()[0].body).toEqual({ screen_share: { view: true, start: true } });
    expect(p.node()).toBeNull();
    expect(p.bar()).toBeNull();
    expect(p.shares()).toEqual([]);
  });

  it('it is asked for in the visitor\'s language, as the visitor whose call it is; its button stands before the call\'s own', async () => {
    const p = await inCall({ locale: 'fa' });
    const [ask] = p.sent.filter((r) => r.what.includes('screen-share'));
    expect([ask.what, ask.query, ask.session]).toEqual(['GET /calls/c1/screen-share', '?locale=fa', 'S1']);
    expect(stands(p)).toEqual({ screen: 'voice', on: true, before: 'dock' });
    expect(p.node()!.textContent).toContain(CALL_WORDS.fa.share);
    expect([p.node()!.lang, p.node()!.dir]).toEqual(['fa', 'rtl']);
    // The line stands beside the panel: it stays when that is closed.
    expect(p.bar()!.parentElement).toBe(p.m.root);
    ONLY(p);
  });

  it('shown by the visitor\'s click, stopped by it: the three requests, and the stop outlives the page', async () => {
    const p = await sharing();
    expect(p.m.lk!.captures).toHaveLength(1);
    expect(p.bar()!.hidden).toBe(false);
    expect(p.bar()!.textContent).toContain(W.live);
    // Closed, the panel takes nothing of the line with it.
    p.m.click('[data-action="minimize"]');
    expect(p.m.root.classList.contains('ccw-is-open')).toBe(false);
    expect(p.bar()!.hidden).toBe(false);
    p.bar()!.querySelector<HTMLElement>('[data-share-stop]')!.click();
    await settle();
    expect(p.m.lk!.screens[0].mediaStreamTrack.readyState).toBe('ended');
    const posts = p.sent.filter((r) => /POST .*screen-share/.test(r.what));
    expect(posts.map((r) => [r.what, r.body, r.session, r.init.keepalive])).toEqual([
      ['POST /calls/c1/screen-share', { sid: 'PA_visitor' }, 'S1', false],
      ['POST /calls/c1/screen-share/stop', { sid: 'PA_visitor', reason: 'stopped' }, 'S1', true],
    ]);
  });

  it('before the room is reached nothing is asked and nothing is there; a room that is never reached has none', async () => {
    let reach!: () => void;
    const p = await inCall({ lk: { connecting: new Promise<void>((r) => { reach = r; }) } });
    await wait(1_000);
    expect(p.shares()).toEqual([]);
    expect(p.m.q('.gs-share, .gs-share-bar')).toBeNull();
    reach();
    await settle();
    expect(p.shares()).toEqual(['GET /calls/c1/screen-share']);
    ONLY(p);
    const failed = await inCall({ lk: { connectError: 'could not connect' } });
    await wait(5_000);
    expect(failed.shares()).toEqual([]);
    expect(failed.m.q('.gs-share, .gs-share-bar')).toBeNull();
  });

  it('while the visitor is still being connected there is nothing to share, and nothing in the way', async () => {
    const p = await inCall({ lk: { present: [] } });
    expect(p.m.screenId()).toBe('joining');
    expect(p.node()).toBeNull();
    p.room().join('operator:a1');
    await settle();
    expect(stands(p)).toEqual({ screen: 'voice', on: true, before: 'dock' });
    ONLY(p);
  });

  it('it goes with the call from screen to screen: the microphone, a lost line, a transfer', async () => {
    const p = await inCall({ lk: { micDenials: 5 } });
    // (That screen says how to allow the microphone, and has no buttons of a call to stand before; the line has its own place.)
    expect(p.m.screenId()).toBe('mic');
    expect(p.node()).toBeNull();
    expect(p.bar()).not.toBeNull();
    p.m.lk!.micDenials = 0;
    void p.c.retryMicrophone!();
    await settle();
    expect(stands(p)).toMatchObject({ screen: 'voice', on: true, before: 'dock' });
    p.room().emit('reconnecting');
    expect(stands(p)).toMatchObject({ screen: 'reconnect', on: true });
    p.room().emit('reconnected');
    expect(stands(p)).toMatchObject({ screen: 'voice', on: true });
    p.call.agent = null;
    await wait(5_000);
    expect(stands(p)).toMatchObject({ screen: 'transfer', on: true, before: 'dock' });
    ONLY(p);
  });

  it('a picture on show stays where it is while the call goes on, and plays on where the screen on show changes', async () => {
    const p = await inCall();
    p.room().show('operator:a1');
    await settle();
    const video = p.node()!.querySelector<HTMLVideoElement>('[data-share-video]')!;
    // (Taken out of the page and put back, a picture has stopped; jsdom's never plays.)
    let played = 0;
    video.play = () => { played += 1; return Promise.resolve(); };
    let moved = 0;
    const seen = new p.m.win.MutationObserver((all) => { for (const r of all) for (const n of [...r.addedNodes, ...r.removedNodes]) if (n === p.node()) moved += 1; });
    seen.observe(p.m.root, { childList: true, subtree: true });
    await wait(4_000);
    expect([moved, played]).toEqual([0, 0]);
    p.room().emit('reconnecting');
    await settle();
    expect(stands(p)).toMatchObject({ screen: 'reconnect', on: true });
    // (Out of the one screen, into the other.)
    expect([moved, played]).toEqual([2, 1]);
    seen.disconnect();
  });

  it('the server is out of reach for a while: the call goes on, and its words are asked for again', async () => {
    let down = true;
    const p = await inCall({ more: (req) => (down && req.path.includes('/screen-share') ? Promise.reject(new TypeError('Failed to fetch')) : undefined) });
    expect(p.shares()).toHaveLength(1);
    expect(p.node()!.hidden).toBe(true);
    expect(p.m.screenId()).toBe('voice');
    down = false;
    await wait(30_000);
    expect(p.node()!.hidden).toBe(false);
    expect(p.node()!.textContent).toContain(W.share);
  });

  it('the panel is built again (another language): the button is there again, in it', async () => {
    const p = await inCall({ bootstrap: { i18n: { available_locales: ['en', 'tr'] } } });
    p.c.setLocale('tr');
    await settle();
    expect(stands(p)).toEqual({ screen: 'voice', on: true, before: 'dock' });
    expect(p.node()!.textContent).toContain(CALL_WORDS.tr.share);
    expect(p.node()!.lang).toBe('tr');
    expect(p.sent[p.sent.length - 1].query).toBe('?locale=tr');
    ONLY(p);
  });
});

describe('a camera is no screen, a screen no camera', () => {
  const pictures = (p: Page) => ({ feed: p.m.qa('.feed video').length, screen: p.node()?.getAttribute('data-shown') ?? null });

  it.each(['the camera first', 'the screen first'])('%s: each where it belongs', async (order) => {
    const p = await inCall({ type: 'video', lk: { present: [] } });
    const o = p.room().join('operator:a1', { video: true });
    const camera = () => { for (const pub of o.trackPublications.values()) if (pub.source !== 'screen_share') p.room().emit('trackSubscribed', pub.track, pub, o); };
    if (order === 'the camera first') { camera(); p.room().show('operator:a1'); } else { p.room().show('operator:a1'); camera(); }
    await settle();
    expect(pictures(p)).toEqual({ feed: 1, screen: 'theirs' });
    const sid = [...o.trackPublications.values()].find((pub) => pub.source === 'camera')!.track.sid;
    const inFeed = () => p.m.qa('.feed video').map((v) => v.getAttribute('data-track-sid'));
    expect(inFeed()).toEqual([sid]);
    expect(stands(p)).toEqual({ screen: 'video', on: true, before: 'vdock' });
    // The stage gives its room to the operator's screen, and takes it back.
    expect(p.m.screen()!.classList.contains('gs-shows')).toBe(true);
    // Their camera off: that they have none on is what the stage says, whatever they show.
    p.room().mute('operator:a1', 'video');
    await settle();
    expect(p.m.q('.scr.on .dock')).not.toBeNull();
    expect(p.node()!.getAttribute('data-shown')).toBe('theirs');
    expect(p.m.screen()!.contains(p.node())).toBe(true);
    p.room().mute('operator:a1', 'video', true);
    p.room().hide('operator:a1');
    await settle();
    expect(pictures(p)).toEqual({ feed: 1, screen: '' });
    expect(inFeed()).toEqual([sid]);
    expect(p.m.qa('.gs-shows')).toEqual([]);
  });

  it('a voice call shows it too, and stays one', async () => {
    const p = await inCall();
    p.room().show('operator:a1');
    await settle();
    expect(pictures(p)).toEqual({ feed: 0, screen: 'theirs' });
    expect(p.m.screenId()).toBe('voice');
    expect(p.node()!.textContent).toContain(W.viewing);
  });

  it('where the operator\'s camera is hidden from the visitor, the screen they show is seen', async () => {
    const p = await inCall({ type: 'video', lk: { present: [] }, bootstrap: { capabilities: { operator_video_visible: false } } });
    const o = p.room().join('operator:a1', { video: true });
    for (const pub of o.trackPublications.values()) p.room().emit('trackSubscribed', pub.track, pub, o);
    p.room().show('operator:a1');
    await settle();
    expect(pictures(p)).toEqual({ feed: 0, screen: 'theirs' });
  });

  it('the visitor\'s own screen is never taken for their camera', async () => {
    const p = await sharing();
    const self = () => p.m.qa('.pip video, .self video').length;
    (p.c as unknown as { _attachLocal(): void })._attachLocal();
    await settle();
    expect(self()).toBe(0);
    expect((p.c as unknown as { _localVideoEl?: unknown })._localVideoEl ?? null).toBeNull();
    // It is not where the camera's own picture is, but small beside Stop.
    expect(p.node()!.getAttribute('data-shown')).toBe('preview');
    // The room keeps the stage's look: only the operator's screen needs its space.
    expect(p.m.qa('.gs-shows')).toEqual([]);
  });

  it('the visitor\'s camera goes on and off beside it', async () => {
    const p = await sharing({ type: 'video', bootstrap: {} });
    p.c.toggleCam();
    await settle();
    p.c.toggleCam();
    await settle();
    expect(p.node()!.getAttribute('data-mine')).toBe('live');
    expect(p.m.lk!.screens[0].mediaStreamTrack.readyState).toBe('live');
  });
});

describe('it ends with what it belongs to', () => {
  /** Nothing captured, nothing in the page, and the server told by this call's own credential. */
  async function over(p: Page, said: Array<string | undefined> = ['interrupted'], session = 'S1') {
    await settle();
    expect(p.m.lk!.screens.every((t) => t.mediaStreamTrack.readyState === 'ended')).toBe(true);
    expect(p.m.q('.gs-share, .gs-share-bar')).toBeNull();
    expect(p.m.qa('.gs-shows')).toEqual([]);
    const stops = p.sent.filter((r) => r.what.endsWith('/screen-share/stop'));
    expect(stops.map((r) => [r.body!.reason, r.session])).toEqual(said.map((reason) => [reason, session]));
    const asked = p.shares().length;
    await wait(60_000);
    expect(p.shares()).toHaveLength(asked);
    expect(p.m.lk!.captures).toHaveLength(p.m.lk!.screens.length);
  }

  it('the visitor hangs up: closed inside the click, whatever the call\'s end takes', async () => {
    const p = await sharing({ more: (req) => (req.path.endsWith('/cancel') ? new Promise<never>(() => {}) : undefined) });
    p.m.click('[data-action="end"]');
    // (The room itself closes a moment later, and the screen on show changes once the server has answered.)
    expect(p.m.lk!.screens[0].mediaStreamTrack.readyState).toBe('ended');
    expect(p.room().localParticipant.trackPublications.size).toBe(0);
    await over(p);
  });

  it('the operator ends the call', async () => {
    const p = await sharing();
    p.call.state = 'ended';
    p.call.seconds = 60;
    await wait(5_000);
    expect(p.m.screenId()).toBe('rating');
    await over(p);
  });

  it('the call goes on in another tab: here it ends, the call does not', async () => {
    const p = await sharing();
    p.room().emit('disconnected', 2);
    await settle();
    expect(p.c.heldCall).not.toBeNull();
    expect(p.sent.filter((r) => r.what.endsWith('/cancel'))).toEqual([]);
    await over(p);
  });

  it('while the operator\'s is on show: nothing of it is left in the panel', async () => {
    const p = await inCall({ type: 'video' });
    const theirs = p.room().show('operator:a1');
    await settle();
    expect(p.m.qa('.gs-shows')).toHaveLength(1);
    p.room().emit('disconnected', 2);
    expect(theirs.on.size).toBe(0);
    await over(p, []);
  });

  it('another room for the same call has its own: the first one\'s is let go', async () => {
    const p = await sharing();
    const first = p.room();
    (p.c as unknown as { connectMedia(): void }).connectMedia();
    await settle();
    expect(p.room()).not.toBe(first);
    expect(p.m.lk!.screens[0].mediaStreamTrack.readyState).toBe('ended');
    ONLY(p);
    expect(p.node()!.getAttribute('data-mine')).toBe('off');
    p.press('start');
    await settle();
    expect(p.room().localParticipant.trackPublications.size).toBe(1);
    expect(first.localParticipant.trackPublications.size).toBe(0);
  });

  it('a claim answered only after the next call has begun is taken back by its own call\'s credential', async () => {
    let answer!: (a: ApiAnswer) => void;
    const p = await inCall({
      bootstrap: { callback_policy: { cooldown_seconds: 0 } },
      more: (req) => (req.method === 'POST' && req.path.endsWith('/calls/c1/screen-share') ? new Promise<ApiAnswer>((r) => { answer = r; }) : undefined),
    });
    p.press('start');
    await settle();
    p.c.reset();
    p.c.startCall('audio');
    p.c.submitCall();
    await settle();
    expect(p.c.callId).toBe('n1');
    answer({ body: { screen_share: { holder: 'visitor', mine: true, blocked: null } } });
    await settle();
    expect(p.sent.filter((r) => /POST .*\/screen-share/.test(r.what)).map((r) => [r.what, r.session])).toEqual([
      ['POST /calls/c1/screen-share', 'S1'], ['POST /calls/c1/screen-share/stop', 'S1'],
    ]);
  });

  it('a lost line: over at once, and after it the visitor starts again, or not', async () => {
    const p = await sharing();
    p.room().emit('signalReconnecting');
    p.room().emit('reconnecting');
    expect(p.m.lk!.screens[0].mediaStreamTrack.readyState).toBe('ended');
    expect(p.node()!.textContent).toContain(W.interrupted);
    await settle();
    p.room().emit('reconnected');
    await wait(30_000);
    expect(p.m.lk!.captures).toHaveLength(1);
    p.press('start');
    await settle();
    expect(p.node()!.getAttribute('data-mine')).toBe('live');
  });

  it('a transfer: the operator leaves, the share with them; the next one sees nothing until the visitor starts again', async () => {
    const p = await sharing();
    p.call.agent = null;
    await wait(5_000);
    expect(p.m.screenId()).toBe('transfer');
    // While the first one is still there they see it, and it says so.
    expect(p.m.lk!.screens[0].mediaStreamTrack.readyState).toBe('live');
    expect(p.bar()!.hidden).toBe(false);
    p.room().leave('operator:a1');
    expect(p.m.lk!.screens[0].mediaStreamTrack.readyState).toBe('ended');
    await settle();
    expect(p.shares().filter((s) => s.endsWith('/stop'))).toHaveLength(1);
    p.room().join('operator:b2');
    p.call.agent = 'agent_2';
    await wait(5_000);
    expect(p.m.screenId()).toBe('voice');
    expect(p.m.lk!.captures).toHaveLength(1);
    // The same room and the same module: one button, ready.
    ONLY(p);
    p.press('start');
    await settle();
    expect(p.node()!.getAttribute('data-mine')).toBe('live');
    expect(p.m.lk!.rooms).toHaveLength(1);
  });

  it('a new call has its own: nothing of the last one\'s room or credential is left in it', async () => {
    const p = await sharing({ bootstrap: { callback_policy: { cooldown_seconds: 0 } } });
    p.c.reset();
    await settle();
    const stops = p.sent.filter((r) => r.what.endsWith('/screen-share/stop'));
    expect(stops.map((r) => [r.what, r.session])).toEqual([['POST /calls/c1/screen-share/stop', 'S1']]);
    const first = p.room();
    p.call.state = 'queued';
    p.c.startCall('audio');
    p.c.submitCall();
    await settle();
    p.call.state = 'active';
    await wait(5_000);
    expect(p.room()).not.toBe(first);
    expect(first.listeners()).toBeLessThan(p.room().listeners());
    ONLY(p);
    p.press('start');
    await settle();
    expect(p.sent.filter((r) => /POST .*\/screen-share$/.test(r.what)).map((r) => [r.what, r.session])).toEqual([['POST /calls/c1/screen-share', 'S1'], ['POST /calls/n1/screen-share', 'N1']]);
    // The files are in already, and are asked for once a page.
    expect(p.scripts()).toHaveLength(1);
  });

  it('the page takes the widget away', async () => {
    const p = await sharing();
    const { presentation } = p.m.ctrl as unknown as { presentation: { destroy(i: unknown): void } };
    presentation.destroy(null);
    p.m.ctrl.render = () => {};
    await over(p);
  });
});

describe('both brands\' builds', () => {
  it.each(['iran', 'respok'] as const)('%s: shown, seen and stopped with the files as they ship', async (shipped) => {
    const p = await sharing({ shipped, type: 'video' });
    expect(stands(p)).toMatchObject({ screen: 'video', on: true });
    p.press('stop');
    p.room().show('operator:a1');
    await settle();
    expect(p.m.screen()!.classList.contains('gs-shows')).toBe(true);
    p.m.click('[data-action="end"]');
    await settle();
    expect(p.m.q('.gs-share, .gs-share-bar')).toBeNull();
    expect(p.shares().filter((s) => s.endsWith('/stop'))).toHaveLength(1);
  }, 120_000);
});
