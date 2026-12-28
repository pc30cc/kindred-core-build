/**
 * For the tests of what a visitor can do with their chat (docs/visitor-widget/P6.md §6):
 * a conversation on screen in each of the six templates, each in its brand's
 * language, with the SHIPPED runtime.js, runtime-menu.js, renderers, extras and
 * late pack (coreFeaturesHarness.ts). Only the server is a stand-in: `route`
 * answers its paths.
 *
 * What Core lent the module, and what the module gave Core, is caught on its
 * way (`part()`), so a test can stand in for another part of the widget (a
 * provider on `ctx.menuItems`) without a second module.
 */
import { boot, click, flush, resetWindow, win, type ApiAnswer, type BootOptions, type Dict, type Harness } from '../coreFeaturesHarness';
import { CONTROL_WORDS } from '../../../../shared/widgetControlsWords';

export interface Template {
  id: string;
  renderer: 'default' | 't1' | 't2';
  locale: 'fa' | 'en';
  /** The template has a ⋯ of its own (runtime-late.js draws it). */
  own: boolean;
}
export const SIX: Template[] = [
  { id: 'default', renderer: 'default', locale: 'fa', own: false },
  { id: 't1', renderer: 't1', locale: 'fa', own: true },
  { id: 't2', renderer: 't2', locale: 'fa', own: true },
  { id: 'intl', renderer: 'default', locale: 'en', own: false },
  { id: 't1-intl', renderer: 't1', locale: 'en', own: true },
  { id: 't2-intl', renderer: 't2', locale: 'en', own: true },
];
/** The two without a ⋯ of their own: runtime-menu.js draws it. */
export const BARE = SIX.filter((t) => !t.own);

export const CDN = 'https://cdn.test/widget/';
export const API = 'https://api.test/api/widget/conversations/';
export const CID = '33333333-3333-4333-8333-333333333333';
export const PAST = '22222222-2222-4222-8222-222222222222';

const T = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
export const said = (id: string, who: 'visitor' | 'agent', text: string, min: number, cid = CID): Dict =>
  ({ id, role: who, sender_type: who === 'agent' ? 'agent' : 'contact', ...(who === 'agent' ? { sender_name: 'سارا' } : {}), text, time: T(min), conversation_id: cid });
export const closedLine = (id = 'cl1', by: 'visitor' | 'system' = 'visitor'): Dict => ({
  id, role: 'system', sender_type: 'system', text: 'The conversation was closed', body: 'The conversation was closed', time: T(0), conversation_id: CID,
  metadata: { kind: 'conversation_closed', by, closed_reason: by === 'visitor' ? 'visitor' : 'inactivity', agent_name: null, operator_name: 'سارا', status: 'closed' },
});
export const THREAD = [said('m1', 'visitor', 'سلام', 5), said('m2', 'agent', 'بفرمایید', 4)];

/** GET …/csat, as the server answers it for an ended chat the visitor may rate. */
export const csat = (over: Dict = {}): Dict => ({
  closed_id: 'cl1', rateable: true, rating: null, operator: { name: 'سارا', avatar: null }, subject: 'operator', transcript: { available: false, to: null }, ...over,
});

const LANGUAGES = [{ id: 'fa', name: 'فارسی', dir: 'rtl' }, { id: 'en', name: 'English', dir: 'ltr' }, { id: 'tr', name: 'Türkçe', dir: 'ltr' }];
export const languageOf = (id: string): Dict => ({
  id, dir: id === 'fa' ? 'rtl' : 'ltr', intl: { fa: 'fa-IR', en: 'en-US', tr: 'tr-TR' }[id], options: LANGUAGES, styleUrl: `${CDN}runtime-lang.12345678.css`,
});

/** `controls` of GET /config with every part of it off but `on`'s. */
export const controls = (locale: 'fa' | 'en' | 'tr', on: Dict = {}): Dict => ({
  controls: { menu: false, window: false, end: false, export: false, words: CONTROL_WORDS[locale], styleUrl: `${CDN}runtime-menu.abc.css`, ...on },
});

export interface Item {
  id: string; order: number; label: string; icon?: string; hint?: string; danger?: boolean; disabled?: boolean; checked?: boolean;
  run: (opener?: HTMLElement) => void;
}
export interface Lent extends Dict {
  own: boolean;
  ctx: Dict & { menuItems: Array<(ctx: unknown) => Item | Item[] | null>; menuNow: () => Item[]; menuChanged: (() => void) | null };
  thread: () => { cid: string | null; past: boolean; ended: boolean; wrote: boolean; any: boolean };
}
export interface Part { refresh: () => void; close: () => void; language: () => void; note: (text: string) => void; transcript: (opener?: HTMLElement) => void; scale: (vm: Dict) => string }
let caught: { lent: Lent; ui: Part } | null = null;
/** What Core lent runtime-menu.js, and what it gave Core. */
export function part(): { lent: Lent; ui: Part } {
  if (!caught) throw new Error('runtime-menu.js is not in');
  return caught;
}
export const partIsIn = () => !!caught;

/** An empty page, nothing stored, no module of an earlier widget. */
export function fresh(): void {
  resetWindow();
  localStorage.clear();
  caught = null;
  let kept: { v: number; create: (lent: Lent) => Part } | undefined;
  Object.defineProperty(win, '__gs_mod_menu', {
    configurable: true,
    get: () => kept,
    set: (mod: { v: number; create: (lent: Lent) => Part }) => {
      kept = { ...mod, create: (lent) => { const ui = mod.create(lent); caught = { lent, ui }; return ui; } };
    },
  });
}

export const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** The stylesheets' answers (jsdom loads none). */
export async function styled(h: Harness, event: 'load' | 'error' = 'load'): Promise<void> {
  await flush(20);
  h.shadow.querySelectorAll('link[data-gs-part], link[data-gs-lang]').forEach((l) => l.dispatchEvent(new Event(event)));
  await flush(10);
}

export interface ChatOptions extends BootOptions {
  /** What of `controls` is on; null: /config has none of it. Default: the menu, End chat and the printout. */
  on?: Dict | null;
  route?: (url: string, init?: RequestInit) => ApiAnswer | Promise<ApiAnswer> | undefined;
  messages?: Dict[];
  /** An earlier conversation, with so many answers not seen yet. */
  past?: number;
  /** The visitor may choose the language. */
  languages?: boolean;
  /** Waits out Core's own open-time focus (the composer, up to 300 ms after the opening). */
  settle?: boolean;
}
/** The conversation CID on screen in `t`, with the module and its stylesheet in. */
export async function chat(t: Template, opts: ChatOptions = {}): Promise<Harness> {
  const { on = { menu: true, end: true, export: true }, route, messages = THREAD, past, languages, settle, config, ...rest } = opts;
  const h = boot({
    renderer: t.renderer,
    realtime: true,
    conversations: [
      { id: CID, status: 'open', operatorName: 'سارا', operatorOnline: true, hasVisitorMessage: true, updatedAt: T(4) },
      ...(past === undefined ? [] : [{ id: PAST, status: 'closed', operatorName: 'سارا', unreadCount: past, unreadReplies: past, endedAt: T(60), updatedAt: T(60), hasVisitorMessage: true }]),
    ],
    history: { [CID]: messages, [PAST]: [said('p1', 'visitor', 'قدیمی', 90, PAST), said('p2', 'agent', 'بله', 80, PAST)] },
    assignedOperator: { name: 'سارا', avatar: null, online: true },
    api: (url, init) => route?.(url, init),
    ...rest,
    config: {
      templateId: t.id, locale: t.locale,
      ...(languages ? { language: languageOf(t.locale), modules: { lang: `${CDN}runtime-lang.12345678.js` } } : {}),
      ...(on ? controls(t.locale, on) : {}),
      ...config,
    },
  });
  // The loader's part of the panel's own close (its × and Escape go through it).
  win.__gs_panel_close = () => { h.runtime.close(); };
  await flush(20);
  h.runtime.__test.openConversation(CID);
  await flush(30);
  h.runtime.__test.setConnectionState('online');
  await styled(h);
  if (settle) { await wait(320); await flush(); }
  return h;
}

export const toggle = (h: Harness) => h.q<HTMLButtonElement>('[data-chat-header] [data-chat-menu-toggle]');
export const menu = (h: Harness) => h.q('[data-chat-header] [data-chat-menu]');
export const isOpen = (h: Harness) => !!menu(h) && !menu(h)!.hidden && toggle(h)!.getAttribute('aria-expanded') === 'true';
export const items = (h: Harness) => Array.from(h.shadow.querySelectorAll<HTMLButtonElement>('[data-chat-header] [data-chat-menu-action]'));
export const idOf = (el: Element | null) => (el ? el.getAttribute('data-chat-menu-action') : null);
export const ids = (h: Harness) => items(h).map(idOf);
export const item = (h: Harness, id: string) => h.q<HTMLButtonElement>(`[data-chat-header] [data-chat-menu-action="${id}"]`);
/** Its words without the line under them. */
export const labelOf = (el: Element | null) => (el?.querySelector('span')?.firstChild?.textContent || '').trim();
export const hintOf = (el: Element | null) => el?.querySelector('small')?.textContent ?? null;
export const active = (h: Harness) => h.shadow.activeElement as HTMLElement | null;
export const sheet = (h: Harness) => h.q('[data-chat-sheet]');
export const input = (h: Harness) => h.q<HTMLTextAreaElement>('[data-msg-input]')!;
/** What a screen reader is told outside the thread (Core's announcer, a moment after it was given the words). */
export async function heard(h: Harness): Promise<string> {
  await wait(70);
  return Array.from(h.panel.children).filter((el) => el.matches('.sr-only[role="status"]')).map((el) => el.textContent).filter(Boolean).join('|');
}
/** The earlier conversation, opened from the list of them: it is only read. */
export async function openPast(h: Harness): Promise<void> {
  h.runtime.setTab('list');
  await flush(10);
  click(h.q(`[data-conversation-open="${PAST}"]`));
  await flush(30);
}
export const posted = (h: Harness, path: string) => h.posts.filter((p) => p.url === `${API}${CID}/${path}`).map((p) => p.body);
export const asked = (h: Harness, name: string) => h.scripts.filter((s) => s.includes(`runtime-${name}`)).length;
/** A provider of another part of the widget; `tell()` as that part says its answer is another one. */
export function offer(...providers: Array<() => Item | Item[] | null>): () => Promise<void> {
  const { ctx } = part().lent;
  ctx.menuItems.push(...providers);
  return async () => { if (ctx.menuChanged) ctx.menuChanged(); await flush(3); };
}
