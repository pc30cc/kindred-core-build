/**
 * A page with the SHIPPED runtime-share.js in a call, for the module's own
 * tests (docs/visitor-widget/P7.md §7.3). What is around it is a fake, each
 * from where it is already decided:
 *
 *  - the room and the browser's question are the call widget's tests' own
 *    (../../callWidget/mountCallWidget.ts), which do what livekit-client does
 *    in the order it does it;
 *  - the call's share route is ./shareServer.ts.
 */
import { JSDOM } from 'jsdom';
import { RoomEvent } from 'livekit-client';
import { vi } from 'vitest';
import {
  installFakeLiveKit, settle, widgetSource,
  type Brand, type FakeLiveKit, type FakeLiveKitControls, type FakeRoom, type FakeScreen, type Mounted,
} from '../../callWidget/mountCallWidget';
import type { ScreenShareView } from '../../../../shared/callScreenShare';
import { CALL_WORDS, type CallWordLocale, type ShareWordKey } from '../../../../shared/widgetCallWords';
import { shareServer, type ShareAnswer, type ShareServer } from './shareServer';

type Dict = Record<string, unknown>;
export type Words = Record<ShareWordKey, string>;
export const words = (locale: CallWordLocale): Words => ({ ...CALL_WORDS[locale] });
export const W = words('en');

export interface ShareState { mine: 'off' | 'starting' | 'live'; shown: null | 'theirs' | 'preview'; can: boolean; why: string }
export interface ShareUi {
  node: HTMLElement;
  bar: HTMLElement;
  start(): void;
  stop(): void;
  state(): ShareState;
  set(next: Dict): void;
  destroy(): void;
}
export interface ShareModule {
  v: number;
  LIMITS: Record<string, number>;
  ability(): { view: true; start: boolean };
  create(o: Dict): ShareUi;
  forCallWidget(ctrl: unknown, host: unknown): unknown;
}

export interface Asked {
  /** `GET`, `POST` or `POST /stop`. */
  what: string;
  body: Dict | undefined;
  /** The request has to outlive the page. */
  last: boolean;
  /** Whether a screen was still captured, and in the room, when it was sent. */
  capturing: boolean;
  inRoom: boolean;
}
export interface SharePageOptions extends Partial<FakeLiveKitControls> {
  /** `config.calls.words` (the chat's); null: they come with the GET's answer, as in the call widget. English by default. */
  words?: Words | null;
  locale?: string;
  dir?: 'ltr' | 'rtl';
  /** `screen_share` of the answer that brought the token; worked out from the room by default. */
  view?: ScreenShareView;
  /** Answers before the server does. */
  answer?: (what: string, body: Dict | undefined) => ShareAnswer | Promise<ShareAnswer> | undefined;
  /** When the right comes (./shareServer.ts). */
  right?: 'before' | 'after' | 'never';
  /** The browser can fill the screen with a picture. */
  fullscreen?: boolean;
  /** Before the module is there: who shows a screen already, … */
  before?: (room: FakeRoom, win: Mounted['win']) => void;
  /** The file as this brand's build ships it. */
  shipped?: Brand;
}

export interface SharePage {
  win: Mounted['win'];
  doc: Document;
  mod: ShareModule;
  ui: ShareUi;
  node: HTMLElement;
  bar: HTMLElement;
  lk: FakeLiveKit;
  room: FakeRoom;
  server: ShareServer;
  asked: Asked[];
  /** What was asked, in order, without the questions that only read. */
  posts(): string[];
  /** How often the module said that it says something else now. */
  changed: () => number;
  q(sel: string): HTMLElement | null;
  /** What is on show of `node` and `bar`: the text of `[data-share-<hook>]`, '' where it is hidden. */
  text(hook: string): string;
  button(hook: string): HTMLButtonElement | null;
  /** A click as a person's (`detail` 1, the second press of a double click 2). */
  press(hook: string, detail?: number): void;
  /** The screen captured last. */
  screen(): FakeScreen;
}

const pages: SharePage[] = [];
/** Between tests: every page is closed, its module first. */
export function closeSharePages(): void {
  for (const p of pages.splice(0)) { p.ui.destroy(); p.win.close(); }
}

/** Whether nothing between it and the page is hidden. */
const seen = (el: Element | null | undefined): boolean => !!el && !el.closest('[hidden]');

export async function sharePage(o: SharePageOptions = {}): Promise<SharePage> {
  const { words: given = W, locale = 'en', dir = 'ltr', answer, right, fullscreen, before, shipped, view, ...media } = o;
  const dom = new JSDOM('<!doctype html><html><body><div id="call"></div></body></html>', { url: 'https://customer.example/page', runScripts: 'outside-only' });
  const win = dom.window as unknown as Mounted['win'];
  const doc = win.document;
  const lk = installFakeLiveKit(win, { picks: 'monitor', present: ['operator:a1'], ...media });
  win.HTMLMediaElement.prototype.play = vi.fn(() => Promise.resolve());
  if (fullscreen) {
    Object.defineProperty(doc, 'fullscreenEnabled', { configurable: true, value: true });
    win.HTMLVideoElement.prototype.requestFullscreen = vi.fn(function (this: Element) { Object.defineProperty(doc, 'fullscreenElement', { configurable: true, value: this }); return Promise.resolve(); });
    doc.exitFullscreen = vi.fn(() => { Object.defineProperty(doc, 'fullscreenElement', { configurable: true, value: null }); return Promise.resolve(); });
  }
  win.eval(widgetSource('../widget/runtime-share.js', shipped));
  const mod = (win as unknown as { __gs_mod_share: ShareModule }).__gs_mod_share;

  const sdk = win as unknown as { LivekitClient: { Room: new (o: unknown) => FakeRoom & { connect(url: string): Promise<void> } } };
  const room = new sdk.LivekitClient.Room({});
  await (room as unknown as { connect(url: string): Promise<void> }).connect('wss://media.example');
  before?.(room, win);
  const lp = room.localParticipant;
  // (The call widget's words come with every GET.)
  const server = shareServer({ room: () => room, right, says: () => (given ? {} : { words: W, language: 'en' }) });
  const asked: Asked[] = [];
  let changes = 0;
  const ui = mod.create({
    sdk: { RoomEvent }, room, view: view ?? server.view(), words: given, locale, dir,
    ask: (method: string, path: string, body?: Dict, last?: boolean) => {
      const what = `${method} ${path}`.trim();
      asked.push({
        what, body, last: !!last,
        capturing: lk.screens.some((t) => t.mediaStreamTrack.readyState === 'live'), inRoom: [...lp.trackPublications.values()].some((p) => p.source === 'screen_share'),
      });
      return Promise.resolve(answer?.(what, body) ?? server.answer(what, body));
    },
    changed: () => { changes += 1; },
  });
  doc.querySelector('#call')!.appendChild(ui.node);
  doc.body.appendChild(ui.bar);

  const q = (sel: string) => doc.querySelector<HTMLElement>(sel);
  const button = (hook: string) => [...doc.querySelectorAll<HTMLButtonElement>(`button[data-share-${hook}]`)].find(seen) ?? null;
  const page: SharePage = {
    win, doc, mod, ui, node: ui.node, bar: ui.bar, lk, room, server, asked,
    posts: () => asked.filter((a) => a.what !== 'GET').map((a) => (a.what === 'POST /stop' ? `stop ${String(a.body!.reason)}` : 'claim')),
    changed: () => changes,
    q, button,
    text: (hook) => [...doc.querySelectorAll<HTMLElement>(`[data-share-${hook}]`)].filter(seen).map((el) => el.textContent ?? '').join('|'),
    press(hook, detail = 1) {
      const node = button(hook);
      if (!node) throw new Error(`no ${hook} to press`);
      node.dispatchEvent(new win.MouseEvent('click', { bubbles: true, cancelable: true, detail }));
    },
    screen: () => lk.screens[lk.screens.length - 1],
  };
  pages.push(page);
  await settle();
  return page;
}

/** A page whose visitor shows their screen. */
export async function sharing(o: SharePageOptions = {}): Promise<SharePage> {
  const p = await sharePage(o);
  p.press('start');
  await settle();
  if (p.ui.state().mine !== 'live') throw new Error(`not shown: ${p.text('say') || p.text('why')}`);
  return p;
}

/** The page's timers; promises are settled by hand. */
export const fakeTimers = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
export const wait = async (ms: number) => { await vi.advanceTimersByTimeAsync(ms); await settle(); };
