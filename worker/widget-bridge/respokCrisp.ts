import type { JSHandle, Page } from '@playwright/test';
import type { BridgeIdentity } from '../../shared/widgetBridge.js';
import type { BridgeAdapter, RemoteMessage } from './adapters.js';
import type { WidgetVisitOptions } from './respokTawk.js';

type CrispWindow = {
  CRISP_WEBSITE_ID?: string;
  $crisp?: { push(args: unknown[]): unknown; get(name: string): unknown; is(name: string): boolean };
  document: { querySelector(selector: string): unknown };
};
function probe() {
  const w = globalThis as unknown as CrispWindow;
  const sdk = w.$crisp;
  const root = w.document.querySelector('.crisp-client, #crisp-chatbox');
  const trace = !!(sdk || w.CRISP_WEBSITE_ID || root || w.document.querySelector('script[src*="client.crisp.chat/"]'));
  const ready = !!root && typeof w.CRISP_WEBSITE_ID === 'string' && !!w.CRISP_WEBSITE_ID.trim()
    && typeof sdk?.push === 'function' && typeof sdk.get === 'function' && typeof sdk.is === 'function';
  return { trace, ready };
}

/** A queued installation snippet alone is not a loaded Crisp widget. */
export async function hasRespokCrisp(page: Page): Promise<boolean> {
  return (await page.evaluate(probe)).ready;
}

type Packet = { event: string; data: Record<string, unknown> };
type Listen = (outgoing: boolean, packet: Packet) => void;
const observers = new WeakMap<Page, Set<Listen>>();

/** Register before navigation since the relay socket often opens before chat:open.
 * Ignore all other sockets and retain neither packet bodies nor chat history. */
export function watchCrispSockets(page: Page): void {
  if (observers.has(page)) return;
  const active = new Set<Listen>();
  observers.set(page, active);
  page.on('websocket', socket => {
    const url = new URL(socket.url());
    if (url.protocol !== 'wss:' || url.port || !/(^|\.)relay\.crisp\.chat$/.test(url.hostname)) return;
    const notify = (outgoing: boolean, payload: string | Buffer) => {
      if (!active.size || typeof payload !== 'string' || payload.length > 65536) return;
      // Only Socket.IO event packets. Never treat a generic acknowledgement,
      // a reconnect transcript or a message echoed on an unrelated socket as a send.
      const head = /^42(?:\/[^,]*,)?\d*(?=\[)/.exec(payload);
      if (!head) return;
      let packet: unknown;
      try { packet = JSON.parse(payload.slice(head[0].length)); } catch { return; }
      if (!Array.isArray(packet)) return;
      const [event, data] = packet;
      if (event !== 'message:send' && event !== 'message:acknowledge:delivered') return;
      if (!data || typeof data !== 'object' || Array.isArray(data)) return;
      for (const observe of active) observe(outgoing, { event, data });
    };
    socket.on('framesent', f => notify(true, f.payload));
    socket.on('framereceived', f => notify(false, f.payload));
  });
}

const fingerprint = (v: unknown) =>
  (typeof v === 'number' && Number.isSafeInteger(v) && v > 0) ||
  (typeof v === 'string' && /^[1-9]\d{0,19}$/.test(v)) ? String(v) : '';

/** Keep the handle tied to this document and the exact SDK instance. Nothing
 * is exposed to other frames via a page-global Playwright binding. */
function bindVisitor() {
  const w = globalThis as unknown as CrispWindow;
  const sdk = w.$crisp!;
  const site = w.CRISP_WEBSITE_ID!;
  let initial = sdk.get('session:identifier');
  const replies: RemoteMessage[] = [];
  const seen = new Set<string>();
  let pending: string | undefined;
  let sentId = '';
  const { state, check } = {
    state() {
      if (w.$crisp !== sdk || w.CRISP_WEBSITE_ID !== site) throw new Error('connection_stopped');
      const session = sdk.get('session:identifier');
      if (initial && initial !== session) throw new Error('connection_stopped');
      if (!initial && typeof session === 'string' && session) initial = session;
      return {
        site, session: typeof session === 'string' ? session : '',
        hidden: sdk.is('chat:hidden'), open: sdk.is('chat:opened'), visible: sdk.is('chat:visible'),
        sentId,
      };
    },
    check() {
      const s = state();
      if (!s.visible || s.hidden || !s.open) throw new Error('composer_unavailable');
    },
  };
  sdk.push(['on', 'message:received', (msg: Record<string, unknown>) => {
    if (!msg || msg.type !== 'text' || typeof msg.content !== 'string' || !msg.content.trim()
        || (msg.from !== undefined && msg.from !== 'operator') || replies.length >= 200) return;
    const id = msg.fingerprint ?? msg.timestamp;
    if (typeof id !== 'string' && typeof id !== 'number') return;
    if (String(id).trim()) replies.push({ key: 'crisp:' + String(id).slice(0, 200), body: msg.content.trim().slice(0, 4000) });
  }]);
  sdk.push(['on', 'message:sent', (msg: Record<string, unknown>) => {
    if (!msg || (typeof msg.fingerprint !== 'number' && typeof msg.fingerprint !== 'string')) return;
    const id = String(msg.fingerprint);
    if (seen.has(id) || seen.size >= 200) return;
    seen.add(id);
    if (pending && msg.type === 'text' && msg.content === pending &&
        (msg.from === undefined || msg.from === 'user') && (!msg.website_id || msg.website_id === site) &&
        (!msg.session_id || msg.session_id === sdk.get('session:identifier'))) sentId = id;
  }]);
  return {
    state,
    open() {
      const s = state();
      if (s.hidden) throw new Error('widget_disabled');
      if (!s.open) sdk.push(['do', 'chat:open']);
    },
    identify(identity: BridgeIdentity) {
      check();
      if (identity.name) sdk.push(['set', 'user:nickname', [identity.name]]);
      if (identity.email) sdk.push(['set', 'user:email', [identity.email]]);
      if (identity.phone) sdk.push(['set', 'user:phone', [identity.phone]]);
    },
    send(body: string) {
      check();
      if (pending) throw new Error('connection_stopped');
      const existing = sdk.get('message:text');
      if (typeof existing === 'string' && existing.trim()) throw new Error('manual_action_required');
      pending = body;
      sdk.push(['do', 'message:send', ['text', body]]);
    },
    drain() { state(); return replies.splice(0); },
  };
}

type Visitor = JSHandle<ReturnType<typeof bindVisitor>>;
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const root = ':is(.crisp-client, #crisp-chatbox)';
const editor = root + ' :is(textarea, [contenteditable=true], [contenteditable=plaintext-only])' +
  ':not([role=searchbox], [placeholder*="search" i], [aria-label*="search" i], [aria-disabled=true]):visible';

async function controls(page: Page) {
  const count = (q: string) => page.locator(root + ' :is(' + q + '):visible').count();
  if (await count('input[type=password], [autocomplete=one-time-code], [data-sitekey], iframe[src*="captcha" i]')) {
    throw new Error('verification_required');
  }
  const name = 'input:is([type=text],:not([type])):is([name="name" i],[autocomplete=name],[name="full_name" i])';
  if (await count('input:not(' + name + ', [type=email], [type=tel], [type=search], [type=file]:not([required], [aria-required=true]), [type=hidden], [type=submit], [type=button]), select, [role=checkbox], [role=radio]')) {
    throw new Error('manual_action_required');
  }
  const names = await count(name);
  const email = await count('input[type=email]');
  const phone = await count('input[type=tel]');
  const editors = page.locator(editor);
  const n = await editors.count();
  if (n > 1 || names > 1 || email > 1 || phone > 1) throw new Error('ambiguous_widget');
  const editable = n === 1 && await editors.isEditable({timeout: 800}).catch(() => false);
  if (editable) {
    const draft = await editors.evaluate(node => {
      const entry = node as unknown as { value?: string; innerText: string };
      return !!(entry.value ?? entry.innerText).trim();
    }, undefined, {timeout: 800});
    if (draft) throw new Error('manual_action_required');
  }
  return { names, email, phone, editable };
}

class RespokCrisp implements BridgeAdapter<'crisp'> {
  readonly provider = 'crisp' as const;
  private visitor?: Visitor;
  private ready = false;
  private used = false;
  private replies: RemoteMessage[] = [];
  constructor(private readonly page: Page, private readonly options: WidgetVisitOptions) {}

  async prepare(identity: BridgeIdentity) {
    if (this.ready) return;
    const visitor = this.visitor ??= await this.page.evaluateHandle(bindVisitor);
    const deadline = Date.now() + (this.options.timeoutMs ?? 15000);
    let identified = false;
    let opened = false;
    let form = false;
    do {
      const s = await visitor.evaluate(v => v.state());
      if (s.hidden) throw new Error('widget_disabled');
      if (!opened && !s.open) {
        await visitor.evaluate(v => v.open());
        opened = true;
      } else if (s.open && s.visible) {
        const c = await controls(this.page);
        form = !!(c.names || c.email || c.phone);
        if ((c.names && !identity.name?.trim()) || (c.email && !identity.email) || (c.phone && !identity.phone)) throw new Error('identity_required');
        if (!identified && (form || c.editable) && (identity.email || identity.phone || identity.name)) {
          await this.options.beforeAction?.();
          await controls(this.page);
          await visitor.evaluate((v, id) => v.identify(id), identity);
          identified = true;
        } else if (c.editable && !form) {
          this.ready = true;
          return;
        }
      }
      await wait(100);
    } while (Date.now() < deadline);
    throw new Error(form ? 'prechat_incomplete' : 'composer_unavailable');
  }

  async send(body: string) {
    if (!this.visitor || !this.ready || this.used) throw new Error('connection_stopped');
    if (body.length > 4000) throw new Error('message_too_long');
    if (!body.trim() || body.includes('\0')) throw new Error('send_unavailable');
    this.used = true;
    const visitor = this.visitor;
    await this.options.beforeAction?.();
    const c = await controls(this.page);
    if (!c.editable || c.email || c.phone || c.names) throw new Error('composer_unavailable');
    const max = Number(await this.page.locator(editor).getAttribute('maxlength', { timeout: 800 }));
    if (max > 0 && body.length > max) throw new Error('message_too_long');
    const before = await visitor.evaluate(v => v.state());
    const sent = new Set<string>();
    const confirmed = new Map<string, string>();
    // A local message:sent event can be optimistic. Match the outgoing visitor
    // fingerprint against a server echo or delivery acknowledgement, scoped to
    // this same site and session. Zero evidence always remains uncertain.
    const listen: Listen = (outgoing, { event, data }) => {
      if (data.website_id !== before.site || typeof data.session_id !== 'string' || !data.session_id ||
          (before.session && before.session !== data.session_id) || (data.origin && data.origin !== 'chat')) return;
      if (event === 'message:send' && data.type === 'text' && data.content === body) {
        const id = fingerprint(data.fingerprint);
        if (!id) return;
        if (outgoing && (!data.from || data.from === 'user') && sent.size < 20) sent.add(id);
        if (!outgoing && data.from === 'user' && confirmed.size < 100) confirmed.set(id, data.session_id);
      } else if (!outgoing && event === 'message:acknowledge:delivered' && Array.isArray(data.fingerprints)) {
        for (const item of data.fingerprints.slice(0, 100)) {
          const id = fingerprint(item);
          if (id && confirmed.size < 100) confirmed.set(id, data.session_id);
        }
      }
    };
    const active = observers.get(this.page);
    active?.add(listen);
    try {
      await visitor.evaluate((v, text) => v.send(text), body);
      const deadline = Date.now() + Math.min(this.options.timeoutMs ?? 10000, 10000);
      do {
        if (confirmed.size) {
          const s = await visitor.evaluate(v => v.state());
          if (s.session) {
            const local = fingerprint(s.sentId);
            for (const [id, session] of confirmed) {
              if (session === s.session && (sent.has(id) || id === local)) return true;
            }
          }
        }
        await wait(100);
      } while (Date.now() < deadline);
      return false;
    } finally { active?.delete(listen); }
  }

  async receive() {
    if (this.visitor && this.ready) this.replies.push(...await this.visitor.evaluate(v => v.drain()));
    return this.replies.slice(0, 200);
  }
  acknowledge(count: number) { this.replies.splice(0, count); }
}

export async function makeRespokCrispAdapter(page: Page, options: WidgetVisitOptions = {}): Promise<BridgeAdapter & { provider: 'crisp' }> {
  const deadline = Date.now() + (options.timeoutMs ?? 20000);
  let trace = false;
  do {
    const state = await page.evaluate(probe);
    if (state.ready) return new RespokCrisp(page, options);
    trace ||= state.trace;
    await wait(150);
  } while (Date.now() < deadline);
  if (await page.locator('iframe#chat-widget:visible, iframe#chat-widget-minimized:visible, .tawk-widget:visible, #tidio-chat:visible, jdiv:visible, iframe#chatwoot_live_chat_widget:visible').count()) {
    throw new Error('widget_provider_mismatch');
  }
  throw new Error(trace ? 'widget_load_timeout' : 'widget_not_found');
}
