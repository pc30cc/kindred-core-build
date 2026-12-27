/**
 * A smart rule that starts a guided flow, with the SHIPPED
 * public/widget/smart-engine.js: pressed, the panel opens and the runtime is
 * given the flow; a runtime from before guided flows opens the chat.
 *
 * @vitest-environment jsdom
 */
import { afterEach, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

const BUNDLE = readFileSync('public/widget/smart-engine.js', 'utf8');
const FLOW = '33333333-3333-4333-8333-333333333333';
let dom: JSDOM;
afterEach(() => { dom.window.close(); });

async function pressed(instance: Record<string, unknown>) {
  dom = new JSDOM('<!doctype html><body></body>', { url: 'https://shop.example/', runScripts: 'outside-only', pretendToBeVisual: true });
  const win = dom.window as unknown as Record<string, unknown> & { eval(s: string): void; document: Document; __gs_smart_start(h: object, c: object): void };
  win.fetch = () => Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
  win.eval(BUNDLE);
  const shell = win.document.body.appendChild(win.document.createElement('div'));
  const triggerOpen = vi.fn(() => { win.__gs_runtime = { _instance: { showSmart: () => false, hideSmart() {}, ...instance } }; });
  win.__gs_smart_start({
    startedAt: Date.now() - 60_000, configData: { _apiBase: 'https://api.test', locale: 'en', position: 'bottom-right', templateId: 'default', brandName: 'N' },
    workspaceId: 'ws-1', isOpen: () => false, runtimeLoaded: () => false, sessionToken: () => 't', shellContentEl: () => shell, visitorIsNew: () => false, online: () => true,
    warn() {}, log() {}, tracks: () => true, vh: (h: object) => h, recoverPost: () => Promise.resolve({ ok: true }), lt: (k: string) => k, widgetLang: () => 'en',
    detectBrowser: () => 'Chrome', detectOS: () => 'macOS', injectPresentationFonts() {}, onOpenIntent() {}, isPhoneViewport: () => false, preloadRuntimeForSmart() {}, triggerOpen, onHistoryChange() {},
  }, { smart: { rules: [{
    id: 'r1', version: 1, status: 'active', priority: 1, trigger_config: { type: 'page_load' }, schedule_config: {}, audience_config: { match: 'all', conditions: [], groups: [] },
    frequency_config: { mode: 'once_per_session' }, content_config: { default_locale: 'en', locales: { en: { title: '', body: 'Something to return?', cta_label: 'Start' } } },
    presentation_config: { mode: 'launcher_nudge', dismissible: true, action: 'start_flow', flow_id: FLOW }, behavior_config: {},
  }], aiProactive: { enabled: false } } });
  let button: HTMLElement | undefined;
  await vi.waitFor(() => { button = [...shell.querySelectorAll<HTMLElement>('button')].find((b) => b.textContent === 'Start'); expect(button).toBeDefined(); }, { timeout: 4000 });
  button!.click();
  await vi.waitFor(() => expect(triggerOpen).toHaveBeenCalled());
}

it('gives the flow to the runtime, once the panel is open', async () => {
  const inst = { startFlow: vi.fn(), setTab: vi.fn() };
  await pressed(inst);
  expect(inst.startFlow.mock.calls).toEqual([[FLOW]]);
  expect(inst.setTab).not.toHaveBeenCalled();
});

it('a runtime that knows no flows opens the chat', async () => {
  const inst = { setTab: vi.fn() };
  await pressed(inst);
  expect(inst.setTab.mock.calls[0][0]).toBe('chat');
});
