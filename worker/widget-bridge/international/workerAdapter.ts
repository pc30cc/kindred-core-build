import type { Frame, Locator, Page, WebSocket } from '@playwright/test';
import type { BridgeAdapter } from '../adapters.js';
import type { WidgetVisitOptions } from '../respokTawk.js';
import type { BridgeIdentity } from '../../../shared/widgetBridge.js';
import { assertBridgeTarget } from '../../../shared/widgetBridgeTargets.js';
import { VisitorSession } from './session.js';
import { checkTidioPanel, tidioLoadIssue, tidioNavigation, tidioPanels, watchTidioLoader } from './tidio.js';

type Brand = 'tidio' | 'livechat' | 'jivochat';
export function isInternationalWorkerProvider(value: string): value is Brand {
  return value === 'tidio' || value === 'livechat' || value === 'jivochat';
}

/** Playwright callback. Bootstrap queues alone do not qualify for automatic selection. */
export function detectInternationalProviders(): Brand[] {
  const w = globalThis as unknown as {
    tidioChatApi?: {getStatus(): string; open(): void};
    LiveChatWidget?: {get?(key: string): {availability?: string}; call(): void; on(): void};
    LC_API?: {open_chat_window(): void; chat_window_maximized(): boolean};
    jivo_api?: {chatMode(): string; open(): void};
  };
  const ready: Brand[] = [];
  try {
    if (typeof w.tidioChatApi?.open === 'function' && ['online', 'offline'].includes(w.tidioChatApi.getStatus())) ready.push('tidio');
  } catch { /* still loading */ }
  try {
    const modern = w.LiveChatWidget;
    if ((typeof modern?.call === 'function' && typeof modern.on === 'function'
          && ['online', 'offline'].includes(modern.get?.('state')?.availability ?? ''))
        || (typeof w.LC_API?.open_chat_window === 'function' && typeof w.LC_API.chat_window_maximized() === 'boolean')) {
      ready.push('livechat');
    }
  } catch { /* still loading */ }
  try {
    if (typeof w.jivo_api?.open === 'function' && ['online', 'offline'].includes(w.jivo_api.chatMode())) ready.push('jivochat');
  } catch { /* still loading */ }
  return ready;
}

// LiveChat Customer Chat RTM. Observe only the exact outgoing message and its
// correlated server response. Neither a draft nor a new chat ID is a receipt.
// https://platform.text.com/docs/messaging/customer-chat-api/v3.5/rtm-reference
type Receipt = { body: string; accepted: boolean; pending?: {
  socket: WebSocket; requestId: string; action: string; index: number;
} };
const active = new WeakMap<Page, Receipt>();
const watching = new WeakSet<Page>();
function validId(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 256 && !!value.trim();
}
function observe(receipt: Receipt | undefined, socket: WebSocket, raw: string | Buffer, outbound: boolean) {
  if (!receipt || receipt.accepted || raw.length > 128_000) return;
  type Event = {type?: string; text?: string};
  let packet: {action?: string; request_id?: string; success?: boolean; type?: string; payload?: {
    event?: Event; chat?: {thread?: {events?: Event[]}}; event_ids?: unknown[]; event_id?: unknown;
  }};
  try { packet = JSON.parse(String(raw)); } catch { return; }
  if (!validId(packet?.request_id) || !packet.payload) return;
  const {action, request_id: requestId, payload} = packet;
  if (outbound) {
    if (receipt.pending || !(action === 'send_event' || action === 'start_chat' || action === 'resume_chat')) return;
    const events = action === 'send_event' ? [payload.event] : payload.chat?.thread?.events;
    if (!Array.isArray(events)) return;
    const index = events.findIndex(e => e?.type === 'message' && e.text === receipt.body);
    if (index >= 0) receipt.pending = {socket, requestId, action, index};
    return;
  }
  const sent = receipt.pending;
  if (!sent || socket !== sent.socket || requestId !== sent.requestId || action !== sent.action || packet.type !== 'response') return;
  receipt.pending = undefined;
  if (packet.success !== true) return;
  receipt.accepted = action === 'send_event' ? validId(payload.event_id)
    : Array.isArray(payload.event_ids) && validId(payload.event_ids[sent.index]);
}

export function watchInternationalSockets(page: Page) {
  if (watching.has(page)) return;
  watching.add(page);
  watchTidioLoader(page);
  page.on('websocket', socket => {
    let u: URL;
    try { u = new URL(socket.url()); } catch { return; }
    if (u.protocol !== 'wss:' || u.port || !/^(?:[a-z0-9-]+\.)*api\.livechatinc\.com$/.test(u.hostname)
        || !/^\/v\d+\.\d+\/customer\/rtm\/ws\/?$/.test(u.pathname)) return;
    socket.on('framesent', frame => observe(active.get(page), socket, frame.payload, true));
    socket.on('framereceived', frame => observe(active.get(page), socket, frame.payload, false));
  });
}

const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
const hostSelectors: Record<Brand, string> = {
  livechat: '#chat-widget-container iframe#chat-widget, iframe#chat-widget, #livechat-full iframe',
  tidio: 'iframe#tidio-chat-iframe, #tidio-chat iframe:not(#tidio-chat-code)',
  jivochat: '#jivo-iframe-container iframe, iframe#jivo-iframe, iframe#jivo_container',
};
const trustedFrames: Record<Brand, RegExp> = {
  livechat: /^(?:secure\.)?(?:livechatinc|livechat|text)\.com$/,
  tidio: /(?:^|\.)(?:tidio\.co|tidio\.com|tidiochat\.com)$/,
  jivochat: /(?:^|\.)(?:jivosite\.com|jivochat\.com|jivo\.ru)$/,
};
function eligibleFrame(frame: Frame, provider: Brand) {
  if (/^about:(?:blank|srcdoc)(?:#.*)?$/.test(frame.url())) return true;
  try {
    const u = new URL(frame.url());
    return u.protocol === 'https:' && !u.port && trustedFrames[provider].test(u.hostname);
  } catch { return false; }
}

// Ignore minimized previews, hidden retired panels and all generic page controls.
async function panels(page: Page, provider: Brand): Promise<Locator[]> {
  const roots: Locator[] = [];
  for (const host of await page.locator(hostSelectors[provider]).all()) {
    if (!await host.isVisible()) continue;
    // Embedded content inside v4 (e.g. a verification form) isn't a second widget.
    if (provider === 'tidio' && await host.evaluate(el => el.getRootNode() !== el.ownerDocument)) continue;
    const element = await host.elementHandle({ timeout: 500 }).catch(() => null);
    if (!element) continue;
    const frame = await element.contentFrame().catch(() => null);
    await element.dispose();
    if (!frame) continue;
    const nativeJivo = provider === 'jivochat' && frame.url().startsWith('https://') && await host.getAttribute('id') === 'jivo_container'
      && new URL(frame.url()).origin === new URL(page.url()).origin && await frame.locator('jdiv').count();
    if (nativeJivo || eligibleFrame(frame, provider)) roots.push(frame.locator('body'));
  }
  if (provider === 'tidio') {
    roots.push(...await tidioPanels(page));
    if (roots.length > 1) throw new Error('ambiguous_widget');
  }
  if (provider === 'jivochat') {
    // Jivo also renders as custom jdiv elements directly in the host document.
    // A zero-size container can have a fixed-position, visible chat panel.
    // Require visibility on the actual editor and a successful hit test.
    const native = page.locator('jdiv:not(jdiv jdiv)')
      .filter({has: page.locator('textarea:visible, [contenteditable="true"]:visible, input:visible')});
    roots.push(...await native.all());
  }
  return roots;
}

type Composer = { root: Locator; field: Locator };
const edit = ':is(textarea, [contenteditable="true"][role="textbox"]):visible';
const unsafe = ':is([type="password"],[autocomplete="one-time-code"],[data-sitekey],iframe[src*="captcha"]):visible';
const human = ':is(select, input:not([type="hidden"],[type="file"],[type="button"],[type="submit"],[type="search"]), ' +
  '[role="checkbox"],[class*="prechat" i],[data-testid*="pre-chat" i],[class*="survey" i]):visible';

// Only the hosted LiveChat visitor profile can receive contact details.
// A same-page preview, a locally drawn iframe, a ticket, and a login form cannot.
async function liveChatProfile(page: Page) {
  const hosts = page.locator('iframe#chat-widget:visible');
  if (await hosts.count() !== 1) return;
  const handle = await hosts.elementHandle({ timeout: 500 });
  if (!handle) return;
  const frame = await handle.contentFrame();
  await handle.dispose();
  if (!frame || !frame.url().startsWith('https://secure.livechatinc.com/')) return;
  const form = frame.locator('form:visible:has(input#name:visible):has(input#email:visible)');
  if (!await form.count()) return;
  if (await form.count() !== 1 || (await panels(page, 'livechat')).length !== 1) throw new Error('ambiguous_widget');
  return {frame, form};
}

async function startLiveChat(page: Page, profile: NonNullable<Awaited<ReturnType<typeof liveChatProfile>>>,
    identity: BridgeIdentity, before: () => Promise<void>) {
  const {form, frame} = profile;
  const action = form.locator('button[type="submit"]:visible, button:not([type]):visible');
  const name = form.locator('input#name:is([type="text"], :not([type])):visible');
  const email = form.locator('input#email[type="email"]:visible');
  const label = /^(?:start (?:a )?(?:new )?chat|chat now|chat ngay bây giờ|bắt đầu (?:chat|trò chuyện)|sohbeti başlat|iniciar chat|démarrer la discussion|شروع گفتگو)$/iu;
  const validate = async () => {
    if ((await liveChatProfile(page))?.frame !== frame) throw new Error('connection_stopped');
    if (await frame.locator(unsafe).count()) throw new Error('verification_required');
    if (await form.locator('input:not([type="hidden"])').count() !== 2 || await form.locator('button').count() !== 1 ||
        await form.locator('select,textarea,iframe,[role="checkbox"],[contenteditable],[data-sitekey],a[href]').count() ||
        await name.count() !== 1 || await email.count() !== 1 || await action.count() !== 1 ||
        !label.test((await action.innerText()).trim()) || !await name.isEditable() || !await email.isEditable()) {
      throw new Error('manual_action_required');
    }
    if (await frame.locator('input:visible:not(#name,#email),select:visible,textarea:visible,[role="checkbox"]:visible').count()) {
      throw new Error('manual_action_required');
    }
  };
  await validate();
  const fields = [{input:name, value:identity.name?.trim()}, {input:email, value:identity.email?.trim()}];
  for (const {input, value} of fields) {
    if (!value && (await input.getAttribute('required') !== null || await input.getAttribute('aria-required') === 'true')) {
      throw new Error('identity_required');
    }
    const previous = await input.inputValue();
    if (previous && previous !== value) throw new Error('manual_action_required');
  }
  if (!fields.some(f => f.value)) throw new Error('identity_required');
  for (const {input, value} of fields) {
    if (!value || await input.inputValue() === value) continue;
    await before();
    await validate();
    if (await input.inputValue()) throw new Error('manual_action_required');
    await input.fill(value,{timeout:3000});
  }
  await before();
  await validate();
  for (const {input, value} of fields) {
    if (await input.inputValue() !== (value || '')) throw new Error('manual_action_required');
  }
  if (!await action.isEnabled() || await form.locator('input:invalid').count()) throw new Error('identity_required');
  await action.click({timeout:3000});
}

export async function findComposer(page: Page, provider: Brand): Promise<Composer | undefined> {
  const found: Composer[] = [];
  for (const root of await panels(page, provider)) {
    if (await root.locator(unsafe).count()) throw new Error('verification_required');
    if (await root.locator(human).count()) throw new Error('manual_action_required');
    if (provider === 'tidio') await checkTidioPanel(root);
    for (const field of await root.locator(edit).all()) {
      const suitable = await field.evaluate((node, brand) => {
        const el = node as unknown as {getAttribute(k:string): string | null; closest(q:string): unknown};
        const hint = ['aria-label','placeholder','id','name','data-testid','class'].map(k => el.getAttribute(k)).join(' ');
        if (/search|email|e-mail|comment|feedback|password|offline|survey|ticket|subject|phone/i.test(hint)) return false;
        if (brand === 'tidio' && el.closest('#tidio-chat-root')) {
          return !el.closest('form,[hidden],[inert],[aria-hidden="true"],[aria-disabled="true"]') &&
            !!el.closest('textarea#new-message-textarea[data-testid="newMessageTextarea"]');
        }
        if (el.closest('form') && !el.closest('#new-message, [data-testid*="message-input"], [class*="composer" i]')) return false;
        return /message|composer|chat-input|chatinput/i.test(hint)
          || !!el.closest('#new-message, [data-testid*="message-input"], [class*="composer" i]')
          || (brand === 'jivochat' && !!el.closest('jdiv[class*="input" i], jdiv[class*="chat" i], ' +
            'jdiv textarea[class^="inputField__"], jdiv textarea[class*=" inputField__"]'));
      }, provider);
      if (suitable && await field.isEditable()) found.push({ root, field });
    }
  }
  if (found.length > 1) throw new Error('ambiguous_widget');
  return found[0];
}

export async function navigateTidio(page: Page, before: () => Promise<void>) {
  const [root] = await tidioPanels(page);
  if (!root) return false;
  const target = await tidioNavigation(root);
  if (!target) return false;
  const button = await target.elementHandle({timeout: 700});
  if (!button) return false;
  try {
    await before();
    // Site state can change during the database/permission check.
    if (await findComposer(page, 'tidio')) return false;
    const [now] = await tidioPanels(page);
    const current = now && await tidioNavigation(now);
    if (!current || !await current.evaluate((node, prev) => node === prev, button)) throw new Error('connection_stopped');
    await button.click({timeout: 1800});
    return true;
  } finally { await button.dispose(); }
}

// A site may display messages optimistically. Only a new, identified visitor
// message with this exact text and an explicit delivered/read state qualifies.
// Unrecognised widget versions stay uncertain. Never replay a submission.
async function receiptIds(root: Locator, body: string, confirmed: boolean) {
  return root.locator('[data-message-id]').evaluateAll((nodes, spec) => {
    const ids: string[] = [];
    for (const node of nodes) {
      const m = node as unknown as {getAttribute(key: string): string | null; textContent: string;
        querySelector(q: string): {textContent: string} | null; getClientRects(): ArrayLike<unknown>};
      const id = m.getAttribute('data-message-id');
      if (!id?.trim()) continue;
      if (spec.confirmed) {
        const sender = m.getAttribute('data-author-type') ?? m.getAttribute('data-sender');
        const status = m.getAttribute('data-delivery-status') ?? m.getAttribute('data-status');
        if (!m.getClientRects().length || !['customer','visitor'].includes(sender ?? '') || !['delivered','read'].includes(status ?? '')) continue;
        if ((m.querySelector('[data-message-text]')?.textContent ?? m.textContent) !== spec.body) continue;
      }
      ids.push(id);
    }
    return ids;
  }, {body, confirmed});
}

export async function makeInternationalAdapter(page: Page, provider: Brand, options: WidgetVisitOptions):
    Promise<BridgeAdapter<Brand> & {provider: Brand}> {
  if (!options.respok || !isInternationalWorkerProvider(provider)) throw new Error('provider_not_allowed');
  const origin = new URL(page.url()).origin;
  const guard = () => {
    if (page.isClosed() || new URL(page.url()).origin !== origin) throw new Error('connection_stopped');
    assertBridgeTarget(page.url());
  };
  const session = new VisitorSession(page, {appId: 'respok', origin, provider,
    timeoutMs: options.timeoutMs ?? (provider === 'tidio' ? 25000 : 15000)}, guard);
  const timeout = options.timeoutMs ?? 15000;
  const check = async () => {
    guard();
    const result = await session.probe();
    if (result.status === 'offline') throw new Error('widget_offline');
    if (result.status === 'wrong_origin') throw new Error('connection_stopped');
    if (result.status !== 'ready') {
      if ((await page.evaluate(detectInternationalProviders)).some(p => p !== provider)) throw new Error('widget_provider_mismatch');
      if (provider === 'tidio') {
        const issue = await tidioLoadIssue(page);
        if (issue) throw new Error(issue);
      }
      throw new Error(result.reason === 'sdk_missing' ? 'widget_not_found' : 'widget_load_timeout');
    }
  };
  try { await check(); } catch (e) { session.dispose(); throw e; }
  let prepared = false;
  let started = false;
  let navigated = false;
  let attempted = false;
  return {
    provider,
    async prepare(identity) {
      if (prepared) return;
      guard();
      const opened = await session.open();
      if (opened.status === 'offline') throw new Error('widget_offline');
      if (opened.status !== 'open_requested') throw new Error('composer_unavailable');
      const until = Date.now() + timeout;
      do {
        guard();
        const profile = provider === 'livechat' ? await liveChatProfile(page) : undefined;
        if (profile) {
          if (!started) {
            started = true;
            await startLiveChat(page, profile, identity, async () => {
              await check();
              await options.beforeAction?.();
              guard();
            });
          }
          await delay(Math.min(150, Math.max(0, until - Date.now())));
          continue;
        }
        const candidate = await findComposer(page, provider);
        if (candidate) {
          await candidate.field.click({trial: true, timeout: Math.min(timeout, 1800)});
          if (provider === 'tidio') {
            await check();
            if (await candidate.field.evaluate(node => {
              const input = node as unknown as {value?: string;innerText:string};
              return !!(input.value ?? input.innerText);
            })) {
              throw new Error('manual_action_required');
            }
          }
          prepared = true;
          return;
        }
        if (provider === 'tidio' && !navigated) {
          navigated = await navigateTidio(page, async () => {
            await options.beforeAction?.();
            await check();
            guard();
          });
        }
        await delay(Math.min(250, Math.max(0, until - Date.now())));
      } while (Date.now() < until);
      throw new Error(started ? 'prechat_incomplete' : 'composer_unavailable');
    },
    async send(body) {
      if (!prepared || attempted) throw new Error('connection_stopped');
      if (!body.trim() || body.length > 2000 || body.includes('\0')) throw new Error('send_unavailable');
      attempted = true;
      const receipt: Receipt = {body, accepted: false};
      try {
        await check();
        const composer = await findComposer(page, provider);
        if (!composer) throw new Error('composer_unavailable');
        const {field, root} = composer;
        await field.click({trial: true, timeout: Math.min(timeout, 1800)});
        const element = await field.elementHandle({timeout: 1000});
        if (!element) throw new Error('composer_unavailable');
        const content = () => element.evaluate(node => {
          const input = node as unknown as {value?: string; innerText: string};
          return input.value ?? input.innerText;
        });
        const max = Number(await element.getAttribute('maxlength'));
        if (max > 0 && body.length > max) throw new Error('message_too_long');
        if (await content()) throw new Error('manual_action_required');
        const seen = new Set(await receiptIds(root, body, false));
        await options.beforeAction?.();
        guard();
        if (provider !== 'tidio') {
          await element.fill(body, {timeout: 3000});
          await check();
          const current = await findComposer(page, provider);
          if (!current || !(await current.field.evaluate((node, original) => node === original, element))
              || await content() !== body) throw new Error('connection_stopped');
          await options.beforeAction?.();
        }
        guard();
        if (provider === 'livechat') active.set(page, receipt);
        if (provider === 'tidio') {
          await check();
          const current = await findComposer(page, provider);
          if (!current || !(await current.field.evaluate((node, original) => node === original, element))) {
            throw new Error('connection_stopped');
          }
          await element.click({trial:true,timeout:Math.min(timeout,1800)});
          if (await content()) throw new Error('manual_action_required');
          const limit = Number(await element.getAttribute('maxlength'));
          if (limit > 0 && body.length > limit) throw new Error('message_too_long');
          guard();
          const result = await session.submit(body);
          if (result.status !== 'submitted') return false;
        } else {
          await element.press('Enter', {timeout: 3000});
        }
        const until = Date.now() + timeout;
        do {
          guard();
          if (receipt.accepted || (await receiptIds(root, body, true)).some(id => !seen.has(id))) return true;
          await delay(Math.min(200, Math.max(0, until - Date.now())));
        } while (Date.now() < until);
        return receipt.accepted;
      } finally {
        active.delete(page);
        session.dispose();
      }
    },
    async receive() { return []; },
  };
}
