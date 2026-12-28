/**
 * One customer's page with both widgets, for the calls of the chat
 * (docs/visitor-widget/P7.md §7.2 to §7.4): the chat as languageWidget.ts puts
 * it there, and the call center's widget of the same workspace beside it, from
 * the same build, by the Install page's tag and its own loader. Every answer
 * is in memory:
 *   - the call widget's server, and the one of a shown screen (FakeCallServer,
 *     callSession.ts);
 *   - the chat's own call: an invitation in the thread, and what its Join gets;
 *   - the media: `window.LivekitClient`, as much of it as the chat's call
 *     engine and the share module use, with an operator whose camera and
 *     screen are canvas pictures, and the browser's own question about a
 *     screen, answered as the test says and counted. A test drives it through
 *     `window.__room`.
 */
import type { Browser, BrowserContext, Locator, Page } from '@playwright/test';
import { API, FILES, LanguageSite, SITE, WS, demoThread, wordsOf, type LanguageBuild, type SiteOptions } from './languageWidget';
import { FakeCallServer, type ScreenPick } from './callSession';
import { baseBootstrap, mergeJson, type JsonObject } from './callScreensFixture';
import { visitorLanguage } from '../../shared/visitorLanguages';

export const DESKTOP = { width: 1280, height: 860 };
export const PHONE = { width: 390, height: 760 };
/** The conversation the chat opens on. */
const THREAD = 'c1';
const INVITATION = 'inv-1';

export interface ChatCallOptions extends Pick<SiteOptions, 'template' | 'calls' | 'config' | 'offered'> {
  phone?: boolean;
  viewport?: { width: number; height: number };
  /** What the call center's bootstrap says beside the fixture's. */
  boot?: JsonObject;
  /** The operator's invitation at the end of the thread. */
  invitation?: 'audio' | 'video';
  /** The browser's own question about a screen is answered with this; 'none': a browser without one. */
  picks?: ScreenPick;
  /** Before a conversation: home. */
  home?: boolean;
}

/** What a test drives in the page: the chat's call as its operator and the browser have it. */
export interface RoomControls {
  /** The operator shows their screen, 1600 x 900, another colour in each corner; `still`: one picture, nothing after it. */
  show(still?: boolean): void;
  hide(): void;
  /** The room service gives the visitor the right to publish a screen, or takes it back. */
  right(given: boolean): void;
  /** Whether the visitor has it now. */
  mayShow(): boolean;
  /** The operator would like to see the visitor's screen. */
  ask(): void;
  /** The room is being recorded, or not any more. */
  record(on: boolean): void;
  /** The browser's own "Stop sharing". */
  stopNatively(): void;
  /** How often the browser's question came up, and whether the visitor's own click was behind it. */
  asked: Array<{ click: boolean }>;
  /** The visitor's screens still captured, and those in the room. */
  screens(): { captured: number; shown: number };
  /** How often each picture was put on an element. */
  attached: Record<string, number>;
}
export type RoomWindow = Window & { __room: RoomControls };

/** Runs in the page before anything of it: the media client, and the browser's question. */
function installRoom(init: { video: boolean; picks: ScreenPick }): void {
  type Handler = (...a: unknown[]) => void;
  type Kind = 'audio' | 'video';
  const RoomEvent = new Proxy({}, { get: (_, name) => name }) as Record<string, string>;
  const attached: Record<string, number> = {};
  let n = 0;

  /** A camera (moving, one colour) or a screen (a page with a coloured square in each corner). */
  function picture(what: 'camera' | 'screen', still = false): MediaStream {
    const canvas = document.createElement('canvas');
    [canvas.width, canvas.height] = what === 'screen' ? [1600, 900] : [640, 480];
    const to = canvas.getContext('2d')!;
    let at = 0;
    const draw = () => {
      to.fillStyle = what === 'screen' ? '#F4F6F8' : '#3C6E71';
      to.fillRect(0, 0, canvas.width, canvas.height);
      if (what === 'screen') {
        to.fillStyle = '#C9D1D9';
        for (let line = 0; line < 9; line++) to.fillRect(260, 150 + line * 72, 1080 - ((line * 210) % 420), 26);
        ([['#FF0000', 0, 0], ['#00C000', 1440, 0], ['#0000FF', 0, 740], ['#FFC800', 1440, 740]] as const).forEach(([colour, x, y]) => { to.fillStyle = colour; to.fillRect(x, y, 160, 160); });
      }
      to.fillStyle = '#FFFFFF';
      to.fillRect(260 + ((at++ * 6) % 300), canvas.height - 100, 30, 30);
    };
    draw();
    const stream = canvas.captureStream(still ? 0 : 12);
    if (still) (stream.getVideoTracks()[0] as CanvasCaptureMediaStreamTrack).requestFrame();
    else setInterval(draw, 80);
    return stream;
  }
  function silence(): MediaStream { return new AudioContext().createMediaStreamDestination().stream; }

  class Track {
    readonly sid = `TR_${++n}`;
    readonly mediaStreamTrack: MediaStreamTrack;
    isMuted = false;
    constructor(readonly kind: Kind, readonly source: string, stream: MediaStream) { this.mediaStreamTrack = stream.getTracks()[0]; }
    attach(el: HTMLMediaElement) {
      attached[this.source] = (attached[this.source] || 0) + 1;
      el.srcObject = new MediaStream([this.mediaStreamTrack]);
      void el.play().catch(() => undefined);
      return el;
    }
    detach(el: HTMLMediaElement) { el.srcObject = null; return el; }
    stop() { this.mediaStreamTrack.stop(); }
  }
  const publication = (track: Track) => ({ track, kind: track.kind, source: track.source, trackSid: track.sid, isMuted: false });
  type Publication = ReturnType<typeof publication>;
  const make = (source: 'camera' | 'microphone') => (source === 'camera' ? new Track('video', source, picture('camera')) : new Track('audio', source, silence()));

  let room: Room;
  class Room {
    readonly handlers: Record<string, Handler[]> = {};
    readonly remoteParticipants = new Map<string, { identity: string; attributes: Record<string, string>; trackPublications: Map<string, Publication> }>();
    isRecording = false;
    readonly localParticipant = {
      identity: 'visitor:a1', sid: 'PA_visitor', permissions: { canPublishSources: [1, 2] }, trackPublications: new Map<string, Publication>(),
      get isMicrophoneEnabled() { return [...this.trackPublications.values()].some((p) => p.source === 'microphone'); },
      get isCameraEnabled() { return [...this.trackPublications.values()].some((p) => p.source === 'camera'); },
      createTracks: (asked: { audio: unknown; video: unknown }) => Promise.resolve([...(asked.audio ? [make('microphone')] : []), ...(asked.video ? [make('camera')] : [])]),
      publishTrack: (track: Track) => {
        const pub = publication(track);
        this.localParticipant.trackPublications.set(track.sid, pub);
        this.emit('LocalTrackPublished', pub);
        return Promise.resolve(pub);
      },
      unpublishTrack: (track: Track, stop = true) => {
        const pub = this.localParticipant.trackPublications.get(track.sid);
        if (stop) track.stop();
        if (this.localParticipant.trackPublications.delete(track.sid)) this.emit('LocalTrackUnpublished', pub);
        return Promise.resolve();
      },
      set: (source: 'camera' | 'microphone', on: boolean) => {
        const pub = [...this.localParticipant.trackPublications.values()].find((p) => p.source === source);
        if (on && !pub) return this.localParticipant.publishTrack(make(source));
        return pub && !on ? this.localParticipant.unpublishTrack(pub.track) : Promise.resolve();
      },
      setMicrophoneEnabled: (on: boolean) => this.localParticipant.set('microphone', on),
      setCameraEnabled: (on: boolean) => this.localParticipant.set('camera', on),
      createScreenTracks: async (asked: unknown) => [new Track('video', 'screen_share', await navigator.mediaDevices.getDisplayMedia(asked as DisplayMediaStreamOptions))],
      publishData: () => Promise.resolve(),
    };
    on(event: string, fn: Handler) { (this.handlers[event] = this.handlers[event] || []).push(fn); return this; }
    off(event: string, fn: Handler) { this.handlers[event] = (this.handlers[event] || []).filter((x) => x !== fn); return this; }
    emit(event: string, ...said: unknown[]) { (this.handlers[event] || []).slice().forEach((fn) => fn(...said)); }
    connect() {
      const operator = { identity: 'operator:b2', attributes: { share_view: '1' }, trackPublications: new Map<string, Publication>() };
      for (const source of ['microphone', ...(init.video ? ['camera'] : [])] as Array<'camera' | 'microphone'>) {
        const track = make(source);
        operator.trackPublications.set(track.sid, publication(track));
      }
      this.remoteParticipants.set('operator', operator);
      return Promise.resolve();
    }
    disconnect() { this.emit('Disconnected', 1); return Promise.resolve(); }
  }

  const captures: MediaStreamTrack[] = [];
  const operators = () => room.remoteParticipants.get('operator')!;
  const shown = () => [...room.localParticipant.trackPublications.values()].filter((p) => p.source === 'screen_share');
  const controls: RoomControls = {
    show(still) {
      const pub = publication(new Track('video', 'screen_share', picture('screen', still)));
      operators().trackPublications.set(pub.trackSid, pub);
      room.emit('TrackSubscribed', pub.track, pub, operators());
    },
    hide() {
      for (const pub of operators().trackPublications.values()) {
        if (pub.source !== 'screen_share') continue;
        operators().trackPublications.delete(pub.trackSid);
        room.emit('TrackUnsubscribed', pub.track, pub, operators());
      }
    },
    right(given) {
      room.localParticipant.permissions = { canPublishSources: given ? [1, 2, 3] : [1, 2] };
      room.emit('ParticipantPermissionsChanged', {}, room.localParticipant);
    },
    ask() { room.emit('DataReceived', new TextEncoder().encode('{"v":1,"t":"ask"}'), operators(), 0, 'screen_share'); },
    record(on) {
      room.isRecording = on;
      room.emit('RecordingStatusChanged', on);
    },
    stopNatively() { for (const { track } of shown()) { track.stop(); track.mediaStreamTrack.dispatchEvent(new Event('ended')); } },
    asked: [],
    mayShow: () => room.localParticipant.permissions.canPublishSources.includes(3),
    screens: () => ({ captured: captures.filter((t) => t.readyState === 'live').length, shown: shown().length }),
    attached,
  };
  Object.defineProperty(navigator.mediaDevices, 'getDisplayMedia', {
    configurable: true,
    value: init.picks === 'none' ? undefined : () => {
      controls.asked.push({ click: navigator.userActivation.isActive });
      if (init.picks === 'refused') return Promise.reject(new DOMException('Permission denied', 'NotAllowedError'));
      const stream = picture('screen'), track = stream.getVideoTracks()[0], settings = track.getSettings.bind(track);
      track.getSettings = () => ({ ...settings(), displaySurface: init.picks });
      captures.push(track);
      return Promise.resolve(stream);
    },
  });
  // The page makes the one room of its call; `room` is it.
  Object.assign(window, { LivekitClient: { Room: function () { return (room = new Room()); }, RoomEvent, Track: { Kind: { Audio: 'audio', Video: 'video' }, Source: { Camera: 'camera', Microphone: 'microphone' } } }, __room: controls });
}

/** A thread that is longer than the panel, so that what stands under it is seen to push it up. */
const longThread = () => [
  ...Array.from({ length: 14 }, (_, i) => ({
    id: `e${i}`, role: i % 2 ? 'agent' : 'visitor', sender_type: i % 2 ? 'agent' : 'contact', ...(i % 2 ? { sender_name: 'Sara' } : {}),
    text: `Earlier line ${i}`, time: new Date(Date.now() - (3000 - i) * 60_000).toISOString(),
  })),
  ...demoThread(),
];

/** The operator's invitation to a call, as the thread carries it. */
export const callInvitation = (channel: 'audio' | 'video') => ({
  id: 'inv', role: 'system', sender_type: 'system', text: '', time: new Date().toISOString(),
  metadata: { kind: 'call_invitation', invitation_id: INVITATION, channel, status: 'pending', expires_at: new Date(Date.now() + 120_000).toISOString() },
});

/**
 * Runs in the page: as much of a call widget of workspace `ws` as the chat
 * looks at and presses (docs/visitor-widget/P7.md §7.2), for the look of the
 * chat's own part. `state` and `staffed` are the test's to write.
 */
export function standInCallWidget(ws: string): void {
  const nothing = () => undefined;
  Object.assign(window, { CallCenterWidget: {
    root: document.createElement('div'), open: false, formData: {}, state: 'online_available', staffed: true,
    bootstrap: { status: 'ok', workspace_id: ws, capabilities: { voice: true, video: true, callback: true }, callback_policy: {}, config: {}, departments: {} },
    isOnline(this: { staffed: boolean }) { return this.staffed; },
    startCall: nothing, openCallback: nothing, takeCall: nothing, render: nothing,
  } });
}

export class ChatCallPage {
  readonly page: Page;
  readonly site: LanguageSite;
  /** The call center's own calls. */
  readonly center = new FakeCallServer();
  /** The call of the chat: who shows a screen in it, and what was asked of its invitation. */
  readonly own = new FakeCallServer();

  private constructor(private readonly context: BrowserContext, page: Page, site: LanguageSite, readonly options: ChatCallOptions) {
    this.page = page;
    this.site = site;
    this.own.share = { holder: null, mine: false, blocked: null };
    this.own.onRight = (given) => { setTimeout(() => { void this.room((room, on) => room.right(on), given).catch(() => undefined); }, 30); };
  }

  /** The chat on the page, closed. */
  static async open(browser: Browser, build: LanguageBuild, options: ChatCallOptions): Promise<ChatCallPage> {
    const { phone = false, invitation, picks = 'window', home = false } = options;
    const context = await browser.newContext({
      viewport: options.viewport ?? (phone ? PHONE : DESKTOP), isMobile: phone, hasTouch: phone,
      timezoneId: 'Asia/Tehran', reducedMotion: 'reduce',
    });
    context.setDefaultTimeout(10_000);
    const page = await context.newPage();
    const thread = [...longThread(), ...(invitation ? [callInvitation(invitation)] : [])];
    const site = new LanguageSite(page, build, {
      template: options.template, offered: options.offered, calls: options.calls, config: options.config,
      conversations: [{ id: THREAD, status: 'open', preview: 'Thank you', unreadCount: 0, updatedAt: new Date().toISOString(), lastMessageAt: new Date().toISOString() }],
      threads: { [THREAD]: thread },
    });
    const s = new ChatCallPage(context, page, site, options);
    await site.route(context);
    await s.answer(context);
    await site.startAt(home ? null : THREAD);
    await page.addInitScript(installRoom, { video: invitation === 'video', picks: phone ? 'none' : picks });
    await site.visit();
    return s;
  }

  /** What both kinds of a call ask, before the chat's own server is. */
  private async answer(context: BrowserContext): Promise<void> {
    await context.route((url) => url.origin === API && /^\/api\/(call-widget|widget\/call-invitations)\//.test(url.pathname), async (r) => {
      const req = r.request(), url = new URL(req.url()), method = req.method();
      const headers = {
        'access-control-allow-origin': SITE, 'access-control-allow-credentials': 'true',
        'access-control-allow-headers': req.headers()['access-control-request-headers'] || 'content-type', 'access-control-allow-methods': 'GET, POST',
      };
      if (method === 'OPTIONS') return r.fulfill({ status: 204, headers });
      const body = JSON.parse(req.postData() || 'null') as Record<string, unknown> | null;
      const say = (value: unknown) => r.fulfill({ status: 200, contentType: 'application/json', headers, body: JSON.stringify(value) });
      if (url.pathname === '/api/call-widget/bootstrap') return say(this.bootstrap());
      if (url.pathname.startsWith('/api/call-widget/')) {
        this.center.api.push({ method, path: url.pathname, body });
        return say(await this.center.answer(method, url.pathname, body, url.search));
      }
      const at = url.pathname.replace(`/api/widget/call-invitations/${INVITATION}`, '');
      this.own.api.push({ method, path: at, body });
      if (at === '/join') {
        return say({ call_id: 'call-1', call_type: this.options.invitation, ws_url: 'wss://media.widget.test', token: 'tok', ...(body?.screen_share ? { screen_share: this.own.share } : {}) });
      }
      if (at.startsWith('/screen-share')) return say(await this.own.answer(method, `/api/call-widget/calls/own${at}`, body, `?locale=${this.language}`));
      return say({ ok: true });
    });
  }

  private bootstrap(): JsonObject {
    const { template, boot = {} } = this.options;
    const base = baseBootstrap(template.includes('intl') ? 'respok' : 'webyar');
    const { name, short, dir, intl } = visitorLanguage(this.language)!;
    return mergeJson(mergeJson(base, {
      workspace_id: WS, i18n: { default_locale: this.language, available_locales: [this.language], languages: [{ id: this.language, name, short, dir, intl }] },
      // No questions before a call: what the call widget asks is its own specs' business.
      config: { pre_call_form_enabled: false, recording_consent_required: false }, recording: { effective_enabled: false, consent_required: false },
      departments: { voice: [], video: [] },
    }), boot);
  }

  get language(): string { return this.options.offered[0]; }
  /** A word of the calls, in the page's language. */
  word(key: string): string { return wordsOf(this.language, 'callx')[key]; }

  /** The call center's widget comes to the page, and is there. */
  async addCallWidget(): Promise<void> {
    await this.page.evaluate(({ src, api, ws }) => {
      const s = document.createElement('script');
      s.async = true;
      s.src = src;
      s.setAttribute('api-base', api);
      s.setAttribute('workspace-id', ws);
      document.body.appendChild(s);
    }, { src: `${FILES}/call-widget/l.js`, api: API, ws: WS });
    await this.page.waitForFunction(() => {
      const host = document.getElementById('call-center-widget-host');
      return !!(window as unknown as { CallCenterWidget?: { root?: unknown } }).CallCenterWidget?.root && !!host && getComputedStyle(host).display !== 'none';
    });
  }

  /** Something in the chat's own root. */
  chat(selector: string): Locator { return this.page.locator('gs-widget').locator(selector); }
  /** Something in the call widget's own root. */
  call(selector: string): Locator { return this.page.locator('#call-center-widget-host').locator(selector); }
  get row(): Locator { return this.chat('[data-gs-calls]:not([hidden])'); }

  /** The chat's panel comes up, its thread connected. */
  async openChat(): Promise<void> {
    await this.site.open();
    if (this.options.home) { await this.chat('.home-root:not(.wy-skeleton)').waitFor(); return; }
    await this.chat('[data-msg-input]').waitFor();
    await this.site.inst("i.__test.setConnectionState('online')");
  }
  /** Joins the operator's call from the invitation in the thread, and is in it. */
  async join(): Promise<void> {
    await this.chat(`[data-ci-action="join"][data-ci-id="${INVITATION}"]`).click();
    await this.chat('[data-call-host] [data-call-surface][data-phase="connected"]').waitFor();
  }
  /** Drives the room, or reads it. */
  room<A, R>(how: (room: RoomControls, arg: A) => R, arg?: A): Promise<R> {
    return this.page.evaluate(`(${how.toString()})(window.__room, ${JSON.stringify(arg ?? null)})`) as Promise<R>;
  }
  /** What stands where: boxes in CSS px, null for what is not on screen. */
  async box(where: Locator): Promise<{ left: number; top: number; right: number; bottom: number; width: number; height: number } | null> {
    const b = await where.first().boundingBox();
    return b && { left: b.x, top: b.y, right: b.x + b.width, bottom: b.y + b.height, width: b.width, height: b.height };
  }

  async close(): Promise<void> {
    await this.context.unrouteAll({ behavior: 'ignoreErrors' });
    await this.context.close();
  }
}
