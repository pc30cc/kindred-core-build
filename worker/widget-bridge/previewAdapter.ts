import type { ElementHandle, Frame, Locator, Page } from '@playwright/test';
import { isInternationalBridgeProvider, type internationalBridgeProviders } from '../../shared/widgetBridge.js';
import { assertBridgeTarget } from '../../shared/widgetBridgeTargets.js';
import { findComposer, isInternationalWorkerProvider, navigateTidio } from './international/workerAdapter.js';
import { tidioLoadIssue } from './international/tidio.js';
import { tawkFrames } from './respokTawk.js';

type Brand = typeof internationalBridgeProviders[number];
type PreviewWindow = {
  location: { origin: string };
  document: { querySelector(selector: string): unknown };
  tidioChatApi?: { getStatus?(): unknown; open?(): void };
  LiveChatWidget?: { get?(key: string): { availability?: string }; call?(name: 'maximize'): void };
  LC_API?: { agents_are_available?(): boolean; open_chat_window?(): void; chat_window_maximized?(): boolean };
  jivo_api?: { chatMode?(): string; open?(o: {start: 'chat'}): {result?: string} | undefined };
  CRISP_WEBSITE_ID?: string;
  $crisp?: { get?(key: string): unknown; is?(key: string): boolean; push?(args: ['do', 'chat:open']): void };
  Tawk_API?: { getStatus?(): string; maximize?(): void };
  $chatwoot?: { toggle?(state: 'open'): void };
  smartsupp?(command: 'chat:open'): void;
};

// This browser callback can only inspect the widget and request its window.
// No message body, contact details, conversation-start or submission methods.
function inspectWindow({brand, origin, open}: {brand: Brand; origin: string; open: boolean}) {
  const w = globalThis as unknown as PreviewWindow;
  if (w.location.origin !== origin) return 'connection_stopped';
  try {
    switch (brand) {
      case 'tidio': {
        const api = w.tidioChatApi;
        if (!api) return 'missing';
        const mode = api.getStatus?.();
        if (mode === 'offline') return 'widget_offline';
        if (mode !== 'online' || !api.open) return 'loading';
        if (open) api.open();
        break;
      }
      case 'livechat': {
        const api = w.LiveChatWidget;
        if (api?.call && api.get) {
          const status = api.get('state')?.availability;
          if (status === 'offline') return 'widget_offline';
          if (status !== 'online') return 'loading';
          if (open) api.call('maximize');
        } else {
          const legacy = w.LC_API;
          if (!legacy && !api) return 'missing';
          const active = legacy?.chat_window_maximized?.();
          if (!legacy?.open_chat_window || typeof active !== 'boolean') return 'loading';
          if (legacy.agents_are_available?.() === false) return 'widget_offline';
          if (open && !active) legacy.open_chat_window();
        }
        break;
      }
      case 'jivochat': {
        const api = w.jivo_api;
        if (!api) return 'missing';
        const mode = api.chatMode?.();
        if (mode === 'offline') return 'widget_offline';
        if (mode !== 'online' || !api.open) return 'loading';
        if (open && api.open({start: 'chat'})?.result === 'fail') return 'composer_unavailable';
        break;
      }
      case 'crisp': {
        const api = w.$crisp;
        if (!api && !w.CRISP_WEBSITE_ID) return 'missing';
        if (!api?.push || !api.is || !api.get || !w.CRISP_WEBSITE_ID ||
            !w.document.querySelector('.crisp-client, #crisp-chatbox')) return 'loading';
        if (api.is('chat:hidden')) return 'widget_disabled';
        if (open && !api.is('chat:opened')) api.push(['do', 'chat:open']);
        if (!api.is('chat:opened') || !api.is('chat:visible')) return 'opening';
        break;
      }
      case 'tawk-to': {
        const api = w.Tawk_API;
        if (!api) return 'missing';
        if (api.getStatus?.() === 'offline') return 'tawk_offline';
        if (!api.maximize) return 'loading';
        if (open) api.maximize();
        break;
      }
      case 'chatwoot':
        if (!w.$chatwoot) return 'missing';
        if (!w.$chatwoot.toggle) return 'loading';
        if (open) w.$chatwoot.toggle('open');
        break;
      case 'smartsupp':
        if (typeof w.smartsupp !== 'function') return 'missing';
        if (open) w.smartsupp('chat:open');
        break;
    }
    return 'open';
  } catch { return open ? 'composer_unavailable' : 'loading'; }
}

const security = ':is(input[type=password],[autocomplete=one-time-code],[data-sitekey],iframe[src*="captcha" i]):visible';
const profile = ':is(input:not([type=hidden],[type=search],[type=button],[type=submit],[type=file]),select,' +
  '[role=checkbox],[role=radio],[role=combobox],[data-testid*="prechat" i],[class*="pre-chat" i]):visible';

async function otherRoots(page: Page, brand: 'crisp' | 'tawk-to' | 'chatwoot' | 'smartsupp') {
  if (brand === 'crisp') return [page.locator(':is(.crisp-client, #crisp-chatbox)')];
  if (brand === 'tawk-to') return (await tawkFrames(page)).map(frame => frame.locator('body'));
  const roots: Locator[] = [];
  for (const frame of page.frames()) {
    if (frame.parentFrame() !== page.mainFrame()) continue;
    const host = await frame.frameElement().catch(() => null);
    if (!host) continue;
    try {
      if (!await host.isVisible()) continue;
      const u = new URL(frame.url());
      const https = u.protocol === 'https:' && !u.port;
      if (brand === 'chatwoot') {
        if (!https || !u.searchParams.get('website_token') ||
            !(await host.getAttribute('id') === 'chatwoot_live_chat_widget' || /(^|\.)chatwoot\.com$/.test(u.hostname))) continue;
      } else {
        const embedded = /^about:(?:srcdoc|blank)(?:#.*)?$/.test(frame.url());
        if (!(https && /(^|\.)smartsupp\.(?:com|io)$/.test(u.hostname)) &&
            !(embedded && await host.evaluate(node => !!node.closest('#smartsupp-widget-container, #smartsupp-widget, iframe[id^="smartsupp-"]')))) continue;
      }
      roots.push(frame.locator('body'));
    } finally { await host.dispose(); }
  }
  return roots;
}

async function editor(page: Page, brand: Brand) {
  if (isInternationalWorkerProvider(brand)) return (await findComposer(page, brand))?.field;
  const selector = brand === 'tawk-to' ? 'textarea.tawk-chatinput-editor' :
    brand === 'chatwoot' ? 'textarea.user-message-input' :
    ':is(textarea, [contenteditable=true], [contenteditable=plaintext-only])';
  const fields: Locator[] = [];
  for (const root of await otherRoots(page, brand)) {
    if (await root.locator(security).count()) throw Error('verification_required');
    if (await root.locator(profile).count()) throw Error('manual_action_required');
    for (const field of await root.locator(selector + ':visible').all()) {
      const suitable = await field.evaluate(node => {
        const el = node as unknown as {closest(q:string):unknown;getAttribute(k:string):string|null};
        if (el.closest('[inert],[aria-hidden=true],[aria-disabled=true],[role=search],[role=searchbox]')) return false;
        const hint = ['aria-label','placeholder','name','class','id','data-testid'].map(k=>el.getAttribute(k)).join(' ');
        return !/search|password|feedback|offline|survey|ticket|phone|email|subject/i.test(hint);
      });
      if (suitable && await field.isEditable()) fields.push(field);
    }
    if (await root.locator('form:visible').count() && !await root.locator('form ' + selector + ':visible').count()) {
      throw Error('manual_action_required');
    }
  }
  if (fields.length > 1) throw Error('ambiguous_widget');
  return fields[0];
}

// A trial mouse click can still reach capturing listeners. Use only DOM hit
// testing, walking from the editor through shadow roots and parent frames.
async function unobstructed(editor: ElementHandle): Promise<boolean> {
  let current: ElementHandle | null = editor;
  let offset: {x:number;y:number} | null = null;
  while (current) {
    const host: ElementHandle = current;
    try {
      const hit: {x:number;y:number} | null = await host.evaluate((element, point) => {
        type HitNode = {
          getBoundingClientRect():{left:number;top:number;width:number;height:number};
          clientLeft:number; clientTop:number;
          getRootNode():{elementFromPoint(x:number,y:number):unknown;host?:HitNode};
          contains(target:unknown):boolean;
        };
        let node = element as unknown as HitNode;
        const rect = node.getBoundingClientRect();
        const x = rect.left + (point ? point.x + node.clientLeft : rect.width / 2);
        const y = rect.top + (point ? point.y + node.clientTop : rect.height / 2);
        for (;;) {
          const tree = node.getRootNode();
          if (!node.contains(tree.elementFromPoint(x,y))) return null;
          if (!tree.host) return {x,y};
          node = tree.host;
        }
      }, offset as {x:number;y:number}|null);
      if (!hit) return false;
      const owner = await host.ownerFrame();
      if (!owner) return false;
      if (!owner.parentFrame()) return true;
      offset = hit;
      current = await owner.frameElement();
    } finally { if (host!==editor) await host.dispose(); }
  }
  return false;
}

/** Supervised, empty-browser preflight. It never constructs a sending adapter,
 * starts a conversation, answers a profile form, types, or presses Enter. */
export async function preparePreview(page: Page, provider: string, guard: () => void, timeoutMs = 25000): Promise<void> {
  if (!isInternationalBridgeProvider(provider)) throw Error('provider_not_allowed');
  const target = new URL(page.url());
  if (target.protocol !== 'https:' || target.port || target.username || target.password) throw Error('connection_stopped');
  assertBridgeTarget(target.href);
  let left = false;
  const onNavigation = (frame: Frame) => { if (frame === page.mainFrame()) left = true; };
  const check = () => {
    guard();
    if (left || page.isClosed() || new URL(page.url()).origin !== target.origin) throw Error('connection_stopped');
  };
  const deadline = Date.now() + timeoutMs;
  const inspect = async (open: boolean) => {
    check();
    const result = await page.evaluate(inspectWindow, {brand:provider, origin:target.origin, open});
    check();
    if (result !== 'open' && result !== 'opening' && result !== 'loading' && result !== 'missing') throw Error(result);
    return result;
  };
  let opened = false;
  let navigated = false;
  let trace = false;
  page.on('framenavigated', onNavigation);
  try {
    check();
    await page.mouse.move(60,80,{steps:4});
    check();
    await page.mouse.wheel(0,320);
    do {
      const state = await inspect(false);
      trace ||= state !== 'missing';
      if (!opened && (state === 'open' || state === 'opening')) {
        const result = await inspect(true);
        opened = result === 'opening' || result === 'open';
      }
      if (opened && state === 'open') {
        const field = await editor(page,provider);
        if (field) {
          const handle = await field.elementHandle({timeout:700});
          if (!handle) throw Error('composer_unavailable');
          try {
            check();
            if (!await unobstructed(handle)) {
              await new Promise(resolve=>setTimeout(resolve,100));
              continue;
            }
            if (await inspect(false) !== 'open') throw Error('composer_unavailable');
            const current = await editor(page,provider);
            if (!current || !await current.evaluate((node,original)=>node===original,handle)) throw Error('composer_unavailable');
            if (await handle.evaluate(node=>{
              const el=node as unknown as {value?:string;innerText:string};
              return !!(el.value ?? el.innerText);
            })) throw Error('manual_action_required');
            check();
            return;
          } finally { await handle.dispose(); }
        }
        if (provider === 'tidio' && !navigated) navigated = await navigateTidio(page,async()=>{
          if (await inspect(false) !== 'open') throw Error('connection_stopped');
        });
      }
      check();
      await new Promise(resolve=>setTimeout(resolve,Math.min(180,Math.max(0,deadline-Date.now()))));
    } while (Date.now() < deadline);
    check();
    if (opened) throw Error('composer_unavailable');
    if (provider === 'tidio') {
      const reason = await tidioLoadIssue(page);
      if (reason) throw Error(reason);
    }
    throw Error(trace ? 'widget_load_timeout' : 'widget_not_found');
  } finally { page.off('framenavigated',onNavigation); }
}
