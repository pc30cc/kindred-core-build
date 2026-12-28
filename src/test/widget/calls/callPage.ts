/**
 * One page with both widgets, for the tests of the call center's calls in the
 * chat (docs/visitor-widget/P7.md §7.2, §7.4): the SHIPPED chat
 * (coreFeaturesHarness.ts) with `config.calls` as the server gives it, and the
 * SHIPPED call widget (public/call-widget) mounted in the same window, as on a
 * customer's page. Only the network is a fake: one fetch answers both.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { vi } from 'vitest';
import { boot, flush, win, resetWindow, type ApiAnswer, type BootOptions, type Dict, type Harness } from '../coreFeaturesHarness';
import { callBootstrap, widgetSource } from '../../callWidget/mountCallWidget';
import { visitorLanguage } from '../../../../shared/visitorLanguages';
import { CALL_WORDS, type CallWordLocale } from '../../../../shared/widgetCallWords';
import { chatPackScript, readWidgetWords } from '../../../../scripts/build/widgetLocales.mjs';

/** Every template a visitor can meet, and the renderer it is drawn by. */
export const TEMPLATES = [
  ['default', 'default'], ['intl', 'default'], ['t1', 't1'], ['t1-intl', 't1'], ['t2', 't2'], ['t2-intl', 't2'],
] as const;
export type Template = (typeof TEMPLATES)[number][0];
const rendererOf = (template: Template) => TEMPLATES.find(([id]) => id === template)![1];

export const WORKSPACE = 'ws-test';
const CDN = 'https://cdn.test/widget/';

/** `calls` of GET /api/widget/config (server/services/widget/calls/publicCalls.ts). */
export const callsConfig = (parts: { actions?: boolean; share?: boolean } = { actions: true }, locale: CallWordLocale = 'en'): Dict => ({
  actions: !!parts.actions, share: !!parts.share, words: { ...CALL_WORDS[locale] },
  styleUrl: parts.actions ? `${CDN}runtime-calls.12345678.css` : null, shareStyleUrl: parts.share ? `${CDN}runtime-share.12345678.css` : null,
});

export interface CallWidgetController {
  open: boolean;
  state: string;
  root: HTMLElement;
  bootstrap: Dict;
  formData: Dict;
  callId: string | null;
  render(): void;
  startCall(kind: string): void;
  mount(options: Dict): void;
}
export interface ChatMenuItem { id: string; order: number; label: string; icon?: string; hint?: string; disabled?: boolean; run(opener?: Element | null): void }

export interface Page extends Harness {
  /** The entries in the chat, null while there are none on screen. */
  row(): HTMLElement | null;
  /** What it offers, in order. */
  does(): string[];
  /** What it says above them. */
  says(): string;
  press(kind: string): void;
  /** The chat menu as P6 draws it: every provider asked, sorted. */
  menu(): ChatMenuItem[];
  /** The call widget's requests, as `METHOD /path`, with their bodies. */
  asked: Array<{ what: string; body: Dict | null }>;
}

/** Each page's runtime-calls.js: one page has one, a test file has many in the same window. */
let made: Array<{ destroy(): void }> = [];
/** Between tests: the page as new. */
export function resetPage(): void {
  for (const ui of made) ui.destroy();
  made = [];
  for (const name of ['CallCenterWidget', 'CallWidgetPresentations', '__ccw_panel']) delete win[name];
  resetWindow();
  for (const store of [localStorage, sessionStorage]) store.clear();
}
/** The shipped runtime-calls.js, as its request leaves it. */
export function callsModule(): void {
  new Function(readFileSync(resolve(process.cwd(), 'public/widget/runtime-calls.js'), 'utf8')).call(window);
  const mod = win.__gs_mod_calls as { create(o: unknown): { destroy(): void } };
  const { create } = mod;
  mod.create = (o) => { const ui = create(o); made.push(ui); return ui; };
}

/** Fires `load` on the stylesheet of each lazy module of the calls that asked for one. */
export function sheets(h: Harness): void {
  h.shadow.querySelectorAll('link[data-gs-call-style]:not([data-in])').forEach((l) => { l.setAttribute('data-in', ''); l.dispatchEvent(new Event('load')); });
}

export async function chatPage(template: Template, opts: BootOptions & {
  /** `config.calls`; null: neither part is on. */
  calls_?: Dict | null;
  /** Answers the call widget's requests (`METHOD /path`). */
  server?: (what: string, body: Dict | null) => ApiAnswer | undefined;
  /** Keeps the modules' stylesheets waiting until `sheets(page)`. */
  holdSheets?: boolean;
} = {}): Promise<Page> {
  const { calls_ = callsConfig(), server, holdSheets, ...rest } = opts;
  const asked: Page['asked'] = [];
  const h = boot({
    renderer: rendererOf(template), realtime: true, calls: callsModule, ...rest,
    config: {
      templateId: template, locale: 'en', widgetLanguage: 'en',
      availability: { state: 'online', offline_mode: 'capture_message', live_chat_enabled: true },
      ...(calls_ ? { calls: calls_ } : {}),
      ...rest.config,
      modules: {
        ...(calls_?.actions ? { calls: `${CDN}runtime-calls.12345678.js` } : {}), ...(calls_?.share ? { share: `${CDN}runtime-share.12345678.js` } : {}),
        ...(rest.config?.modules as Dict | undefined),
      },
    },
    api: (url, init) => {
      const own = rest.api?.(url, init);
      if (own) return own;
      if (url.includes('/api/widget/departments/visible')) return { body: { mode: 'general', visible_departments: [], default_department_id: null } };
      if (!url.includes('/api/call-widget/')) return undefined;
      const what = `${init?.method || 'GET'} ${new URL(url).pathname}`;
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) as Dict : null;
      asked.push({ what, body });
      return server?.(what, body) ?? { body: {} };
    },
  });
  // As the loader closes the panel for Core (loader.js triggerClose).
  win.__gs_panel_close = () => { h.runtime.close(); };
  // A realtime driver is handed Core's own ctx, where the menu is found.
  const driver = win.__gs_mod_rt_centrifugo as { create(...a: unknown[]): unknown };
  const create = driver.create;
  let ctx: Dict = {};
  driver.create = (...args) => { ctx = args[0] as Dict; return create.apply(driver, args); };
  await flush(20);
  h.runtime.setTab('chat');
  if (!holdSheets) sheets(h);
  await flush(20);
  const row = () => {
    const node = h.panel.querySelector<HTMLElement>('[data-gs-calls]');
    return node && !node.hidden ? node : null;
  };
  return {
    ...h, asked, row,
    does: () => Array.from(row()?.querySelectorAll('[data-calls-do]') ?? []).map((b) => b.getAttribute('data-calls-do')!),
    says: () => row()?.querySelector('[data-calls-say]')?.textContent ?? '',
    // As a browser's own click: the button has the focus.
    press: (kind) => {
      const button = row()!.querySelector<HTMLElement>(`[data-calls-do="${kind}"]`)!;
      button.focus();
      button.click();
    },
    menu: () => (((ctx.menuItems as Array<(c: Dict) => ChatMenuItem | ChatMenuItem[] | null>) ?? []))
      .flatMap((ask) => ask(ctx) ?? []).sort((a, b) => a.order - b.order),
  };
}

/** Mounts the shipped call widget on the page, its bootstrap answered with `over`. */
export function callWidget(over: Dict = {}): CallWidgetController {
  if (!win.CallCenterWidget) {
    for (const file of ['presentation-registry.js', 'presentation-default.js', 'presentation-default-panel.js', 'runtime.js']) new Function(widgetSource(file)).call(window);
  }
  const widget = win.CallCenterWidget as CallWidgetController;
  widget.mount({
    apiBase: 'https://api.test', origin: 'https://app.test', activeSessionKey: `ccw_active:${WORKSPACE}:https://api.test`,
    bootstrap: callBootstrap({ workspace_id: WORKSPACE, ...over }, { locale: 'en' }),
  });
  return widget;
}
/** A call widget's server that puts the visitor's call in the line, then says `call.state` of it. */
export const callServer = (call: { state: string }) => (what: string): ApiAnswer | undefined => {
  if (what === 'POST /api/call-widget/calls/request') return { body: { call_id: 'cc-1', session: 'session-1', call_state: 'queued', queue_position: 1 } };
  if (what === 'GET /api/call-widget/calls/cc-1/status') return { body: { call: { state: call.state, call_type: 'audio' }, position: 1 } };
  if (what === 'POST /api/call-widget/callbacks/request') return { body: { callback_id: 'cb-1' } };
  return { body: { ok: true } };
};
/** A call invitation as it stands in the thread. */
export const invitation = (id = 'inv-1', channel: 'audio' | 'video' = 'audio'): Dict => ({
  id: `sys-${id}`, role: 'system', sender_type: 'system', conversation_id: 'c1', text: '', body: '', time: new Date().toISOString(),
  metadata: { kind: 'call_invitation', invitation_id: id, channel, status: 'pending', expires_at: new Date(Date.now() + 120_000).toISOString() },
});
/** The chat opened on a thread with an invitation, whose Join is answered (`more`: beside what every join gets). */
export const invited = (channel: 'audio' | 'video' = 'audio', more: (join: Dict) => Dict = () => ({})) => ({
  hint: { tab: 'chat', conversationId: 'c1' }, conversations: [{ id: 'c1' }], history: { c1: [invitation('inv-1', channel)] },
  api: (url: string, init?: RequestInit): ApiAnswer | undefined => (/\/call-invitations\/[^/]+\/join$/.test(url)
    ? { body: { call_id: 'call-1', call_type: channel, ws_url: 'wss://rt.test', token: 't', ...more(JSON.parse(String(init!.body)) as Dict) } }
    : url.includes('/call-invitations/') ? { body: { ok: true } } : undefined),
});
/** A chat whose visitor may choose English or Persian, each with its own /config (`more(id)`). */
export function speaking(more: (id: 'en' | 'fa') => Dict) {
  const words = readWidgetWords().core;
  const config = (id: 'en' | 'fa'): Dict => ({
    enabled: true, locale: id, widgetLanguage: 'auto', availability: { state: 'online', offline_mode: 'capture_message', live_chat_enabled: true },
    language: {
      id, dir: visitorLanguage(id)!.dir, intl: visitorLanguage(id)!.intl, packUrl: `${CDN}runtime-i18n-${id}.12345678.js`, styleUrl: `${CDN}runtime-lang.12345678.css`,
      options: ['en', 'fa'].map((o) => ({ id: o, name: visitorLanguage(o)!.name, dir: visitorLanguage(o)!.dir })),
    },
    ...more(id),
  });
  return {
    pack: (file: string) => { const { id, dir, intl } = visitorLanguage(file)!; return chatPackScript(id, { dir, intl, core: words[id] }); },
    config: { ...config('en'), modules: { lang: `${CDN}runtime-lang.12345678.js` } },
    api: (url: string): ApiAnswer | undefined => (url.includes('/api/widget/config?') ? { body: config(new URL(url).searchParams.get('ui_language') as 'fa') } : undefined),
  };
}
/** The visitor picks it, and it is there. */
export async function speak(page: Page, id: string): Promise<void> {
  page.runtime.__test.language!.pick(id);
  await vi.waitFor(() => { if (page.panel.lang !== id) throw new Error('not yet'); }, { timeout: 3000 });
  await flush(5);
}
/** The chat's call engine, as the test drives it (`on.state('connected')`). */
export function fakeEngine(): Record<string, (payload: unknown) => void> {
  const on: Record<string, (payload: unknown) => void> = {};
  win.__gs_token = { get: () => 'tok', set() {}, onChange() { return () => {}; }, vc: '' };
  (win.__gs_call as Dict).engine = { connect: () => Promise.resolve(), disconnect() {}, on(event: string, fn: (payload: unknown) => void) { on[event] = fn; } };
  return on;
}

/** The stylesheets of the call widget's own root are in: its panel can open. */
export function callWidgetSheets(): void {
  document.querySelector('#call-center-widget-host')!.shadowRoot!.querySelectorAll('link').forEach((l) => l.onload?.(new Event('load')));
}
/** A second passes: what the module looks at while it is on screen. */
export const aSecond = () => new Promise((r) => setTimeout(r, 1050));
