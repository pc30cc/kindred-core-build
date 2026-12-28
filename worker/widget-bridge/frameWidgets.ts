/**
 * Chat widgets that draw their panel in a frame and offer no "send" call of
 * their own that reaches the team: Chatwoot (self-hosted ones and Gapify,
 * which is built on it), Muchat, Tawk.to and Smartsupp. The message is typed
 * in the widget's own box, like a visitor, and counts as sent only when the
 * widget's server took it: the POST that carried it was accepted, or the
 * server echoed it on the widget's socket. Checked on live sites, 2026-12-24.
 * RESPOK goes on sooner, once the message left the browser (sendReceipt.ts).
 *
 * Send only: replies are read by the team on that site, so receive() is empty.
 */
import { prepareRespokTawk, type WidgetVisitOptions } from './respokTawk.js';
import type { Frame, Locator, Page } from '@playwright/test';
import type { BridgeIdentity } from '../../shared/widgetBridge.js';
import { goftinoFieldValue, pickDepartments, pressCovered, type BridgeAdapter } from './adapters.js';
import { expectSend } from './sendReceipt.js';

export type FrameWidgetProvider = 'gapify' | 'chatwoot' | 'muchat' | 'tawk-to' | 'smartsupp';

/** What the page's sockets receive, from before the first navigation on. */
const listeners = new WeakMap<Page, Set<(payload: string) => void>>();
export function watchPageSockets(page: Page): void {
  const heard = new Set<(payload: string) => void>();
  listeners.set(page, heard);
  page.on('websocket', socket => socket.on('framereceived', frame => {
    if (heard.size) for (const hear of heard) hear(String(frame.payload));
  }));
}

const sameText = (a: unknown, b: string) => typeof a === 'string' && a.replace(/\s+/g, ' ').trim() === b.replace(/\s+/g, ' ').trim();
/** Its longest run of text without a line break or an emoji, which Tawk.to rewrites as :names:. */
const longestRun = (body: string) => body.split(/\n|\p{Extended_Pictographic}/u).map(line => line.trim()).reduce((best, line) => line.length > best.length ? line : best, '');

function carries(value: unknown, body: string): boolean {
  if (typeof value === 'string') return sameText(value, body);
  if (!value || typeof value !== 'object') return false;
  return Object.values(value).some(item => carries(item, body));
}

/** An accepted POST that carried the message itself. */
export function postedMessage(provider: FrameWidgetProvider, url: string, postData: string | null, body: string): boolean {
  let path: string;
  try { path = new URL(url).pathname; } catch { return false; }
  if (provider === 'gapify' || provider === 'chatwoot') {
    if (!/\/api\/v1\/widget\/(messages|conversations)$/.test(path)) return false;
  } else if (provider === 'muchat') {
    if (!/\/v2\/widget\/[^/]+\/messages\/new$/.test(path)) return false;
  } else return false; // Tawk.to and Smartsupp send over their socket.
  try { return carries(JSON.parse(postData || ''), body); } catch { return false; }
}

/** The server's echo of the visitor's own message on the widget's socket. */
export function echoedMessage(provider: FrameWidgetProvider, payload: string, body: string): boolean {
  const mine = provider === 'tawk-to' ? payload.includes('"visitorMessage"') && payload.includes('"ut":"v"')
    : provider === 'smartsupp' ? payload.includes('"chat.message_received"') && payload.includes('"subType":"contact"') : false;
  return mine && payload.includes(JSON.stringify(longestRun(body)).slice(1, -1));
}

/** A form field's value. Muchat's phone field sits after a +98 country button. */
export function frameFieldValue(provider: FrameWidgetProvider, hint: string, type: string, identity: BridgeIdentity): string {
  const asked = goftinoFieldValue(`${hint} ${type}`.toLowerCase(), identity);
  if (provider === 'muchat' && type === 'tel') return (identity.phone || '').replace(/\D/g, '').replace(/^(0098|98|0)(?=9\d{9}$)/, '');
  // Chatwoot takes a phone only with its country code (danava-ai.ir).
  if ((provider === 'gapify' || provider === 'chatwoot') && asked && asked === identity.phone) return asked.replace(/[^\d+]/g, '').replace(/^(0098|98|0)(?=9\d{9}$)/, '+98');
  if (type === 'number') return asked === '' ? '' : (asked ?? '').replace(/\D/g, '') || '0';
  return asked ?? '-';
}

interface FrameWidget {
  /** Which of the page's frames may hold the panel. */
  frame(frame: Frame): boolean;
  composer: string;
}
const websiteToken = (frame: Frame) => /[?&]website_token=/.test(frame.url());
// Both draw in frames without an address of their own.
const localFrame = (frame: Frame) => /^about:/.test(frame.url());
const widgets: Record<FrameWidgetProvider, FrameWidget> = {
  gapify: { frame: websiteToken, composer: 'textarea.user-message-input' },
  chatwoot: { frame: websiteToken, composer: 'textarea.user-message-input' },
  muchat: { frame: websiteToken, composer: 'textarea' },
  'tawk-to': { frame: localFrame, composer: 'textarea.tawk-chatinput-editor' },
  smartsupp: { frame: localFrame, composer: 'textarea' },
};
const FIELDS = 'input:not([type="file"]):not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="search"]):not([type="submit"]):not([type="button"])';

/** Tawk.to's home page has a help-center search box: not a form. */
const NOT_SEARCH = ':not([placeholder*="جست"]):not([placeholder*="earch"])';

/** Which of these widgets the page runs. In the page: arrow functions only. */
export const detectFrameWidget = () => {
  const g = globalThis as unknown as Record<string, { toggle?: unknown; open?: unknown; maximize?: unknown } | undefined>;
  if (typeof g.$gapify?.toggle === 'function') return 'gapify';
  if (typeof g.$muchat?.open === 'function') return 'muchat';
  if (typeof g.$chatwoot?.toggle === 'function') return 'chatwoot';
  if (typeof g.Tawk_API?.maximize === 'function') return 'tawk-to';
  if (typeof g.smartsupp === 'function') return 'smartsupp';
  return null;
};

/** Chatwoot's form takes a field's value a moment after it is typed. */
const settle = (ms = 700) => new Promise(resolve => setTimeout(resolve, ms));

export class FrameWidgetAdapter implements BridgeAdapter {
  private composer: Locator | undefined;
  /** A first form that asks for the message itself: it leaves with the form. */
  private messageForm: { field: Locator; submit: Locator } | undefined;
  constructor(private readonly page: Page, private readonly kind: FrameWidgetProvider,
    private readonly options: WidgetVisitOptions = {}) {}

  private async open() {
    await this.page.evaluate(kind => {
      type Sdk = { toggle(state: string): void; open(): void; maximize(): void };
      const g = globalThis as unknown as { $gapify: Sdk; $chatwoot: Sdk; $muchat: Sdk; Tawk_API: Sdk; smartsupp(command: string): void };
      try {
        if (kind === 'gapify') g.$gapify.toggle('open');
        else if (kind === 'chatwoot') g.$chatwoot.toggle('open');
        else if (kind === 'muchat') g.$muchat.open();
        else if (kind === 'tawk-to') g.Tawk_API.maximize();
        else g.smartsupp('chat:open');
      } catch { /* not ready yet: asked again */ }
    }, this.kind);
  }

  /** Who is writing, through the widget's own identity call where it needs no signature. */
  private async identify(identity: BridgeIdentity) {
    await this.page.evaluate(({ kind, identity }) => {
      type User = { setUser(id: string, user: Record<string, string>): void };
      const g = globalThis as unknown as { $gapify: User; $chatwoot: User; smartsupp(command: string, value: string): void };
      try {
        if (kind === 'gapify' || kind === 'chatwoot') {
          if (identity.email) (kind === 'gapify' ? g.$gapify : g.$chatwoot).setUser(identity.email, { name: identity.name, email: identity.email });
        } else if (kind === 'smartsupp') {
          g.smartsupp('name', identity.name);
          if (identity.email) g.smartsupp('email', identity.email);
          if (identity.phone) g.smartsupp('phone', identity.phone);
        }
      } catch { /* the message itself says who is writing */ }
    }, { kind: this.kind, identity });
  }

  private async visible(locator: Locator): Promise<Locator[]> {
    const found: Locator[] = [];
    for (let i = 0, count = Math.min(await locator.count().catch(() => 0), 30); i < count; i++) {
      if (await locator.nth(i).isVisible().catch(() => false)) found.push(locator.nth(i));
    }
    return found;
  }

  async prepare(identity: BridgeIdentity) {
    if (this.composer || this.messageForm) return;
    if (this.kind === 'tawk-to' && this.options.respok) {
      this.composer = await prepareRespokTawk(this.page, identity, this.options);
      return;
    }
    const { frame: holds, composer } = widgets[this.kind];
    await this.identify(identity);
    let submitted = false;
    let formShown = false;
    const until = Date.now() + 35000;
    for (let i = 0; Date.now() < until; i++) {
      if (i % 8 === 0) await this.open();
      for (const frame of this.page.frames()) {
        if (frame === this.page.mainFrame() || !holds(frame)) continue;
        const inputs = await this.visible(frame.locator(FIELDS).and(frame.locator(NOT_SEARCH)));
        // Chatwoot's first form may ask for the message only.
        const areas = await this.visible(frame.locator('form textarea'));
        const box = await this.visible(frame.locator(composer));
        const asksMessage = areas.length > 0 && !box.length;
        formShown = inputs.length > 0 || asksMessage;
        if (formShown) {
          if (submitted) continue;
          // Tawk.to's offline form is an e-mail of at most 500 characters
          // (dreamperfume.ir), not a chat: the message does not fit.
          if (this.kind === 'tawk-to' && (await this.visible(frame.locator('textarea:not(.tawk-chatinput-editor)'))).length) throw new Error('widget_offline');
          await this.fillForm(frame, inputs, asksMessage ? areas[0] : undefined, identity);
          if (this.messageForm) return;
          submitted = true;
          continue;
        }
        if (box.length) { this.composer = box[0]; return; }
        if (i % 4 === 3) await this.pressStart(frame);
      }
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    throw new Error(submitted && formShown ? 'identity_required' : submitted ? 'widget_offline' : 'composer_unavailable');
  }

  /** The panel's home page, or the bubble a new visitor is greeted with. */
  private async pressStart(frame: Frame) {
    if (this.kind === 'gapify' || this.kind === 'chatwoot') {
      const close = (await this.visible(frame.locator('.close-unread-button')))[0];
      const start = close ?? (await this.visible(frame.locator('button:not(.chat-bubble)').filter({ hasText: /گفتگو|مکالمه|پیام|چت|شروع|conversation|chat|message/i })))[0];
      if (start) await pressCovered(start).catch(() => {});
    } else if (this.kind === 'tawk-to') {
      const start = (await this.visible(frame.getByText(/^\s*((ایجاد |شروع )?(گفت\u200c?و?\u200c?گو|مکالمه)ی? (جدید|تازه)|شروع گفتگو|new conversation|start chat|chat now)/i)))[0];
      if (start) await pressCovered(start).catch(() => {});
    }
  }

  private async fillForm(frame: Frame, inputs: Locator[], message: Locator | undefined, identity: BridgeIdentity) {
    const values: { field: Locator; value: string }[] = [];
    for (const field of inputs) {
      const { hint, type } = await field.evaluate(node => {
        type Node = { textContent: string | null; parentElement: Node | null };
        const input = node as unknown as Node & { type: string; placeholder: string; name: string; labels?: ArrayLike<Node> | null };
        const hint = [...Array.from(input.labels ?? []).map(label => label.textContent ?? ''), input.placeholder, input.name].join(' ').trim();
        // Tawk.to writes the question beside the field, tied to it by nothing.
        let near = input.parentElement;
        for (let i = 0; i < 4 && near && !near.textContent?.trim(); i++) near = near.parentElement;
        return { type: input.type, hint: hint || (near?.textContent ?? '').slice(0, 80) };
      });
      const value = frameFieldValue(this.kind, hint, type, identity);
      if (!value) throw new Error('identity_required');
      values.push({ field, value });
    }
    const buttons = await this.visible(frame.locator('form button[type="submit"], form button:not([type="button"])'));
    const submit = buttons[buttons.length - 1] ?? (await this.visible(frame.locator('form button')))[0]
      ?? (await this.visible(frame.locator('button').filter({ hasText: /^\s*(ثبت|شروع|ارسال|submit|start|send)/i })))[0];
    if (!submit) throw new Error('identity_required');
    for (const { field, value } of values) await field.fill(value, { timeout: 5000 });
    await pickDepartments(frame.locator('form'));
    if (message) this.messageForm = { field: message, submit };
    else { await settle(); await pressCovered(submit); }
  }

  async send(body: string) {
    const field = this.messageForm?.field ?? this.composer;
    if (!field) throw new Error('composer_unavailable');
    const limit = Number(await field.getAttribute('maxlength'));
    if (limit > 0 && body.length > limit) throw new Error('message_too_long');
    let confirm!: (value: boolean) => void;
    const receipt = new Promise<boolean>(resolve => { confirm = resolve; });
    const respok = this.options.respok ? expectSend(this.page, this.kind, body, this.options.timeoutMs) : undefined;
    const onResponse = (response: { ok(): boolean; url(): string; request(): { method(): string; postData(): string | null } }) => {
      if (response.request().method() !== 'POST' || !postedMessage(this.kind, response.url(), response.request().postData(), body)) return;
      if (response.ok()) confirm(true); else respok?.tell('refused');
    };
    const onSocket = (payload: string) => { if (echoedMessage(this.kind, payload, body)) confirm(true); };
    let requested = false;
    const onRequest = (request: { method(): string; url(): string; postData(): string | null }) => {
      if (request.method() !== 'POST' || !postedMessage(this.kind, request.url(), request.postData(), body)) return;
      requested = true;
      respok?.tell('left');
    };
    this.page.on('request', onRequest);
    this.page.on('response', onResponse);
    listeners.get(this.page)?.add(onSocket);
    const timer = setTimeout(() => confirm(false), 22000);
    try {
      await field.fill(body, { timeout: 5000 });
      if (this.messageForm) {
        // Pressed again only while no request with the message has left.
        for (let press = 0; press < 3 && !requested; press++) {
          await settle();
          await pressCovered(this.messageForm.submit).catch(() => {});
          for (let i = 0; i < 6 && !requested; i++) await settle(500);
        }
      } else await field.press('Enter', { timeout: 5000 });
      void respok?.settled().then(confirm);
      return await receipt;
    } finally {
      clearTimeout(timer);
      respok?.stop();
      this.page.off('request', onRequest);
      this.page.off('response', onResponse);
      listeners.get(this.page)?.delete(onSocket);
    }
  }

  async receive() { return []; }
}
