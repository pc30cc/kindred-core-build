import { explicitAiResponder } from './aiReply.js';
import { hasOtherChat, tawkState, type WidgetVisitOptions } from './respokTawk.js';
import { hasRespokCrisp, makeRespokCrispAdapter } from './respokCrisp.js';
import { detectInternationalProviders, isInternationalWorkerProvider, makeInternationalAdapter } from './international/workerAdapter.js';
import { tidioLoadIssue } from './international/tidio.js';
import { internationalBridgeProviders, isInternationalBridgeProvider } from '../../shared/widgetBridge.js';
import { FrameWidgetAdapter, detectFrameWidget } from './frameWidgets.js';
import { createHash, randomUUID } from 'node:crypto';
import type { Page, Locator } from '@playwright/test';
import type { BridgeIdentity, BridgeSelectors } from '../../shared/widgetBridge.js';
// The worker reads and writes the stored provider ids, never the API's (providerIds.ts).
import {
  storedBridgeProviders as bridgeProviders,
  type StoredBridgeAllowedProvider as BridgeAllowedProvider,
  type StoredBridgeProvider as BridgeProvider,
} from '../../server/services/widgetBridge/providerIds.js';

export interface RemoteMessage { key: string; body: string; aiLabel?: string }
// Supervised sessions may have a different provider set. The default remains
// restricted to stored ids, including every existing automatic adapter.
export interface BridgeAdapter<P extends string = BridgeAllowedProvider> {
  readonly provider?: P;
  prepare(identity: BridgeIdentity): Promise<void>;
  send(body: string): Promise<boolean>;
  receive(): Promise<RemoteMessage[]>;
  acknowledge?(count: number): void;
}

export function messageKeys(messages: Array<{ id: string | null; body: string }>): RemoteMessage[] {
  const occurrences = new Map<string, number>();
  const result = messages.filter(m => m.body.trim()).map(m => {
    const body = m.body.trim().slice(0, 4000);
    const hash = createHash('sha256').update(body).digest('hex');
    const count = (occurrences.get(hash) || 0) + 1; occurrences.set(hash, count);
    // Prefer stable provider IDs. Repeated identical replies are distinct.
    return { key: m.id ? `id:${m.id.slice(0, 200)}` : `dom:${hash}:${count}`, body };
  });
  return [...new Map(result.map(message => [message.key, message])).values()];
}

const webyar: BridgeSelectors = {
  root: '.shell', launcher: '.launcher', start: '[data-home-action="chat"]',
  name: '[data-prechat="name"]', email: '[data-prechat="email"]', phone: '[data-prechat="phone"]',
  formSubmit: '[data-prechat-submit]', composer: '[data-msg-input]', send: '[data-send-btn]',
  inbound: '.msg-row.operator:not(.ai-thinking-row) .msg-text',
  outbound: '.msg-row.visitor .msg-text',
};

/** A scoped DOM adapter never clicks/fills unrelated forms on the site. */
export class DomAdapter implements BridgeAdapter {
  constructor(private readonly page: Page, private readonly selectors: BridgeSelectors) {}
  private async root(): Promise<Locator> {
    if (this.selectors.frame) {
      const root = this.page.frameLocator(this.selectors.frame).locator(this.selectors.root || 'body');
      await root.first().waitFor({ state: 'visible', timeout: 15000 });
      if (await root.count() !== 1) throw new Error('ambiguous_widget');
      return root;
    }
    // Locator CSS pierces open shadow DOM. A WebYar widget can also be
    // embedded in an iframe; do not assume it is in the top document.
    for (const frame of this.page.frames()) {
      const root = frame.locator(this.selectors.root!);
      if (await root.count() === 1 && await root.isVisible()) return root;
    }
    throw new Error('widget_not_found');
  }
  private async optionalClick(root: Locator, selector?: string) {
    if (!selector) return;
    const button = root.locator(selector);
    if (await button.count() === 1 && await button.isVisible()) await button.click({ timeout: 5000 });
  }
  async prepare(identity: BridgeIdentity) {
    const root = await this.root();
    if (!(await root.locator(this.selectors.composer!).isVisible().catch(() => false))) {
      await this.optionalClick(root, this.selectors.launcher);
      await this.optionalClick(root, this.selectors.start);
    }
    for (const key of ['name', 'email', 'phone'] as const) {
      const selector = this.selectors[key];
      if (!selector) continue;
      const field = root.locator(selector);
      if (await field.count() === 1 && await field.isVisible()) {
        if (!identity[key]) {
          if (await field.getAttribute('required') !== null || await field.getAttribute('aria-required') === 'true') {
            throw new Error('identity_required');
          }
          continue;
        }
        await field.fill(identity[key], { timeout: 5000 });
      }
    }
    await this.optionalClick(root, this.selectors.formSubmit);
    const composer = root.locator(this.selectors.composer!);
    try { await composer.waitFor({ state: 'visible', timeout: 15000 }); }
    catch { throw new Error('composer_unavailable'); }
    if (await composer.count() !== 1 || !await composer.isEditable()) throw new Error('composer_unavailable');
  }
  async send(body: string): Promise<boolean> {
    const root = await this.root();
    const composer = root.locator(this.selectors.composer!);
    const outbound = root.locator(this.selectors.outbound!);
    const before = await outbound.count();
    await composer.fill(body, { timeout: 5000 });
    if (this.selectors.send) {
      const send = root.locator(this.selectors.send);
      if (await send.count() !== 1 || !await send.isEnabled()) throw new Error('send_unavailable');
      await send.click({ timeout: 5000 });
    } else { await composer.press('Enter', { timeout: 5000 }); }
    // Require a new outgoing bubble; filling the composer alone is not a
    // successful send. Provider acknowledgement is stronger where available.
    for (let i = 0; i < 20; i++) {
      const texts = await outbound.allTextContents();
      if (texts.length > before && texts.slice(before).some(text => text.trim() === body)) return true;
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    return false;
  }
  async receive() {
    const root = await this.root();
    const messages = await root.locator(this.selectors.inbound!).evaluateAll((nodes, idAttr) => nodes.map(node => {
      const row = node.closest('.msg-row') || node;
      const id = idAttr ? row.getAttribute(idAttr) || node.getAttribute(idAttr)
        : row.getAttribute('data-message-id') || row.querySelector('[data-msg-reply]')?.getAttribute('data-msg-reply') || null;
      // WebYar's copy action holds the entire text while its typing animation
      // still displays only part. Do not save every animation frame as a reply.
      const body = row.querySelector('[data-msg-copy]')?.getAttribute('data-msg-copy') || node.textContent || '';
      return { id, body };
    }), this.selectors.messageIdAttribute || null);
    return messageKeys(messages);
  }
}

export class WebyarAdapter extends DomAdapter {
  constructor(private readonly widgetPage: Page, selectors: BridgeSelectors) { super(widgetPage, selectors); }
  override async send(body: string) {
    // WebYar paints optimistic bubbles BEFORE the HTTP result. Wait for its
    // actual message id so a failed network send is never labelled sent.
    const receipt = this.widgetPage.waitForResponse(response => {
      try {
        return new URL(response.url()).pathname === '/api/widget/message'
          && response.request().method() === 'POST'
          && response.request().postDataJSON()?.message === body;
      } catch { return false; }
    }, { timeout: 10000 }).then(async response => {
      if (!response.ok()) return false;
      const data = await response.json();
      return typeof data.message_id === 'string' && data.message_id.length > 0;
    }).catch(() => false);
    await super.send(body);
    return receipt;
  }
}

/** Crisp's published SDK gives visitor sends and operator reply events. */
export class CrispAdapter implements BridgeAdapter {
  private messages: RemoteMessage[] = [];
  private sent = new Map<string, number>();
  private installed = false;
  constructor(private readonly page: Page) {}
  async prepare(identity: BridgeIdentity) {
    await this.page.waitForFunction(() => Boolean((globalThis as unknown as { $crisp?: { get?: unknown } }).$crisp?.get), undefined, { timeout: 15000 });
    if (!this.installed) {
      await this.page.exposeFunction('__bridgeCrispEvent', (kind: string, data: Record<string, unknown>) => {
        if (data.type !== 'text' || typeof data.content !== 'string') return;
        if (kind === 'sent') this.sent.set(data.content, (this.sent.get(data.content) || 0) + 1);
        else {
          const id = data.fingerprint ?? data.timestamp;
          if (id === undefined) return; // never invent an id that duplicates after reconnect
          this.messages.push({ key: `crisp:${String(id).slice(0, 200)}`, body: data.content.trim().slice(0, 4000) });
        }
      });
      await this.page.evaluate(() => {
        const win = globalThis as unknown as { $crisp: { push(value: unknown[]): void }; __bridgeCrispEvent(kind: string, data: unknown): void };
        win.$crisp.push(['on', 'message:received', (data: unknown) => win.__bridgeCrispEvent('received', data)]);
        win.$crisp.push(['on', 'message:sent', (data: unknown) => win.__bridgeCrispEvent('sent', data)]);
      });
      this.installed = true;
    }
    await this.page.evaluate(identity => {
      const crisp = (globalThis as unknown as { $crisp: { push(value: unknown[]): void } }).$crisp;
      crisp.push(['set', 'user:nickname', [identity.name]]);
      if (identity.email) crisp.push(['set', 'user:email', [identity.email]]);
      if (identity.phone) crisp.push(['set', 'user:phone', [identity.phone]]);
      crisp.push(['do', 'chat:open']);
    }, identity);
  }
  async send(body: string) {
    const before = this.sent.get(body) || 0;
    await this.page.evaluate(body => {
      (globalThis as unknown as { $crisp: { push(value: unknown[]): void } }).$crisp.push(['do', 'message:send', ['text', body]]);
    }, body);
    for (let i = 0; i < 20; i++) {
      if ((this.sent.get(body) || 0) > before) return true;
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    return false;
  }
  async receive() { return this.messages.slice(0, 200); }
  acknowledge(count: number) { this.messages.splice(0, count); }
}

/**
 * What a Raychat form field gets, from its label and type. A question we have
 * no answer for («استان», «مقصد سفر») gets a dash: Raychat takes no message
 * until every field of a forced form has a value.
 */
export function raychatFieldValue(hint: string, identity: BridgeIdentity, type = 'text'): string {
  const value = goftinoFieldValue(hint.toLowerCase(), identity);
  // A number field takes digits only («کد سفارش», chenaarmarket.ir): "-"
  // cannot be typed there, and the whole site failed on it.
  if (type === 'number') return value === '' ? '' : (value ?? '').replace(/\D/g, '') || '0';
  return value ?? '-';
}

/** Current Raychat visitor SDK; never use its display-only offline method. */
/**
 * The site's own elements can lie over the widget and take the click
 * (retopi.com, 2026-12-23): then press the button itself. A click that timed
 * out was never made, so nothing is pressed twice.
 */
export const pressCovered = (button: Locator) => button.click({ timeout: 1500 })
  .catch(() => button.dispatchEvent('click', undefined, { timeout: 1500 }));

export class RaychatAdapter implements BridgeAdapter {
  private messages: RemoteMessage[] = [];
  private sent = new Map<string, number>();
  private installed = false;
  constructor(private readonly page: Page) {}
  async prepare(identity: BridgeIdentity) {
    await this.page.waitForFunction(() => {
      const sdk = (globalThis as unknown as { Raychat?: { sendMessage?: unknown; on?: unknown } }).Raychat;
      return typeof sdk?.sendMessage === 'function' && typeof sdk?.on === 'function';
    }, undefined, { timeout: 15000 });
    if (!this.installed) {
      await this.page.exposeFunction('__bridgeRaychatEvent', (kind: string, data: Record<string, unknown>) => {
        if (data.type !== 'text' || typeof data.content !== 'string') return;
        if (kind === 'sent') this.sent.set(data.content, (this.sent.get(data.content) || 0) + 1);
        else {
          const id = data.id ?? data._id ?? data.messageId ?? data.timestamp ?? randomUUID();
          this.messages.push({ key: `raychat:${String(id).slice(0, 200)}`, body: data.content.trim().slice(0, 4000) });
        }
      });
      await this.page.evaluate(() => {
        const win = globalThis as unknown as { Raychat: { on(event: string, fn: (event: { detail: Record<string, unknown> }) => void): void }; __bridgeRaychatEvent(kind: string, data: unknown): void };
        win.Raychat.on('raychat_getMessage', event => win.__bridgeRaychatEvent('received', event.detail));
        win.Raychat.on('raychat_sendMessage', event => win.__bridgeRaychatEvent('sent', event.detail));
      });
      this.installed = true;
    }
    await this.page.evaluate(identity => {
      const sdk = (globalThis as unknown as { Raychat: { setUser(identity: unknown): void; openWidget(): void } }).Raychat;
      sdk.setUser({ ...identity, updateOnce: false }); sdk.openWidget();
    }, identity);
    await this.passForm(identity);
  }
  /**
   * A site can put a form before the chat. Raychat skips it when setUser()
   * already answers it (name, phone, e-mail); a form with any other question
   * stays, hides the message box, and the server refuses every message
   * («required form fields», 71040.ir, 2026-12-23). Fill it like a visitor.
   * An open message box means there is nothing to fill.
   */
  private async passForm(identity: BridgeIdentity) {
    // Raychat's own frame only, never a form of the site.
    const frame = this.page.frameLocator('iframe#raychat_widget').first();
    const form = frame.locator('form').filter({ has: this.page.locator('button[type="submit"]') }).first();
    // The start button carries no type attribute; every other home button says "button".
    const start = frame.locator('button:not([type="button"])').first();
    let starts = 0;
    let submitted = false;
    for (let i = 0; i < 20; i++) {
      if (await form.isVisible().catch(() => false)) {
        if (!submitted) { await this.fillForm(form, identity); submitted = true; }
      } else if (await frame.locator('textarea').first().isVisible().catch(() => false)) return;
      // The home page: its start button opens the chat. A click during
      // the opening animation is lost, so it is tried again while still there.
      else if (!submitted && starts < 3 && i % 4 === 1 && await start.isVisible().catch(() => false)) {
        starts++;
        await pressCovered(start).catch(() => {});
      }
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    // No message box: a message would be lost, so say so before sending.
    if (submitted) {
      if (await form.isVisible().catch(() => false)) throw new Error('identity_required');
      // The form was accepted and no box followed: the site closes its chat
      // outside its office hours (aminansar.ir, glorimi.ir, 2026-12-23).
      throw new Error('widget_offline');
    }
    if (starts) throw new Error('composer_unavailable');
  }
  private async fillForm(form: Locator, identity: BridgeIdentity) {
    const fields = form.locator('input, textarea');
    const values: { field: Locator; value: string }[] = [];
    for (let i = 0, count = await fields.count(); i < count; i++) {
      const field = fields.nth(i);
      if (!await field.isVisible().catch(() => false)) continue;
      const hint = await field.evaluate(node => {
        const input = node as unknown as { type: string; placeholder: string; labels?: ArrayLike<{ textContent: string | null }> | null };
        return [...Array.from(input.labels ?? []).map(label => label.textContent ?? ''), input.placeholder, input.type].join(' ');
      });
      const value = raychatFieldValue(hint, identity, await field.getAttribute('type') ?? 'text');
      if (!value) throw new Error('identity_required');
      values.push({ field, value });
    }
    for (const { field, value } of values) await field.fill(value, { timeout: 5000 });
    await pickDepartments(form);
    await pressCovered(form.locator('button[type="submit"]').first());
  }
  async send(body: string) {
    const before = this.sent.get(body) || 0;
    const accepted = await this.page.evaluate(body => {
      const sdk = (globalThis as unknown as { Raychat: { sendMessage(body: string): { success?: boolean } } }).Raychat;
      return sdk.sendMessage(body)?.success === true;
    }, body);
    if (!accepted) return false;
    for (let i = 0; i < 20; i++) {
      if ((this.sent.get(body) || 0) > before) return true;
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    return false;
  }
  async receive() { return this.messages.slice(0, 200); }
  acknowledge(count: number) { this.messages.splice(0, count); }
}

/**
 * Which identity value a Goftino pre-chat field asks for, from its placeholder,
 * name or type (Persian or English). null: a field we do not know.
 */
export function goftinoFieldValue(hint: string, identity: BridgeIdentity): string | null {
  // Not a bare «شماره»: «شماره سفارش» is an order number, not a phone.
  if (/موبایل|همراه|تلفن|تماس|phone|mobile|\btel\b/.test(hint)) return identity.phone || '';
  if (/ایمیل|پست الکترونیک|e-?mail/.test(hint)) return identity.email || '';
  if (/نام|name/.test(hint)) return identity.name || '';
  // Some start forms ask for the first message itself (seen on 3030pc.ir:
  // «پیام خود را اینجا بنویسید»). A greeting opens the chat; the campaign's
  // message follows in the message box, so it is never cut or sent twice.
  if (/پیام|سوال|سؤال|متن|message|question/.test(hint)) return GOFTINO_FORM_GREETING;
  return null;
}
export const GOFTINO_FORM_GREETING = 'سلام';
/** A field of Goftino's offline contact form that takes the visitor's message. */
export function goftinoMessageField(hint: string) {
  return /توضیح|شرح|پیام|سوال|سؤال|سووال|مشکل|متن|درخواست|message|question|description/.test(hint);
}

/** Types a value key by key, as a visitor does, so the widget's own key handlers run. */
async function typeLikeVisitor(field: Locator, value: string) {
  await field.click({ timeout: 5000 });
  await field.fill('', { timeout: 5000 });
  await field.pressSequentially(value, { delay: 40, timeout: 15000 });
  await field.press('Tab', { timeout: 5000 }).catch(() => {});
}

/**
 * Some Goftino forms ask which department the visitor wants (seen on
 * aason.ir: select#onstartassign, «بخش مورد نظر را انتخاب کنید», whose first
 * option is that prompt). Owner, 2026-12-18: pick one and send. A list still
 * on its prompt gets its first real option; a list already set is left.
 */
export async function pickDepartments(form: Locator) {
  const lists = form.locator('select');
  const count = await lists.count();
  for (let i = 0; i < count; i++) {
    const list = lists.nth(i);
    if (!await list.isVisible().catch(() => false)) continue;
    const state = await list.evaluate(node => {
      const select = node as unknown as { selectedIndex: number; options: ArrayLike<{ value: string; text: string; disabled: boolean }> };
      const options = Array.from(select.options);
      const current = options[select.selectedIndex];
      const prompt = !current || select.selectedIndex === 0 && (/انتخاب|select|choose/i.test(current.text) || !current.value || current.value === '1');
      const next = options.findIndex((option, index) => index > 0 && !option.disabled && option.value && !/انتخاب|select|choose/i.test(option.text));
      return { prompt, next };
    });
    if (state.prompt && state.next > 0) await list.selectOption({ index: state.next }, { timeout: 5000 });
  }
}

/** Goftino.sendMessage is display-only. Submit through its visitor form. */
export class GoftinoAdapter implements BridgeAdapter {
  /** Nobody online: the message goes through Goftino's offline contact form. */
  private offline: Locator | null = null;
  private messages: RemoteMessage[] = [];
  private sent = new Map<string, number>();
  private installed = false;
  private readonly selectors: BridgeSelectors;
  constructor(private readonly page: Page, selectors: BridgeSelectors = {}) {
    this.selectors = {
      frame: '#goftino_w', root: 'body', launcher: '#box-widget-icon',
      composer: '#box-send textarea#m', send: '#box-send .fix-content .btn-send',
      ...selectors,
    };
  }
  private async showFrame() {
    await this.page.evaluate(frameSelector => {
      const doc = (globalThis as unknown as { document: { querySelector(selector: string): { style: { setProperty(name: string, value: string, priority: string): void } } | null } }).document;
      const view = globalThis as unknown as { getComputedStyle(node: unknown): { display: string; visibility: string; opacity: string } };
      const frame = doc.querySelector(frameSelector);
      if (!frame) return;
      const style = view.getComputedStyle(frame);
      if (style.display === 'none') frame.style.setProperty('display', 'block', 'important');
      if (style.visibility === 'hidden') frame.style.setProperty('visibility', 'visible', 'important');
      if (style.opacity === '0') frame.style.setProperty('opacity', '1', 'important');
    }, this.selectors.frame || '#goftino_w').catch(() => {});
  }
  async prepare(identity: BridgeIdentity) {
    await this.page.waitForFunction(() => {
      const sdk = (globalThis as unknown as { Goftino?: { open?: unknown; setUser?: unknown } }).Goftino;
      return typeof sdk?.open === 'function' && typeof sdk?.setUser === 'function';
    }, undefined, { timeout: 15000 });
    if (!this.installed) {
      await this.page.exposeFunction('__bridgeGoftinoEvent', (kind: string, data: Record<string, unknown>) => {
        if (data.type !== 'text' || typeof data.content !== 'string' || !data.content.trim()) return;
        if (kind === 'sent') this.sent.set(data.content, (this.sent.get(data.content) || 0) + 1);
        else {
          // Published events do not promise message IDs or offline history.
          const id = data.id ?? data.messageId ?? randomUUID();
          this.messages.push({ key: `goftino:${String(id).slice(0, 200)}`, body: data.content.trim().slice(0, 4000), ...(explicitAiResponder(data.bridgeResponderLabel) ? { aiLabel: explicitAiResponder(data.bridgeResponderLabel) } : {}) });
        }
      });
      await this.page.evaluate(() => {
        const win = globalThis as unknown as {
          addEventListener(event: string, callback: (event: { detail: unknown }) => void): void;
          __bridgeGoftinoEvent(kind: string, data: unknown): void;
        };
        win.addEventListener('goftino_sendMessage', event => win.__bridgeGoftinoEvent('sent', event.detail));
        win.addEventListener('goftino_getMessage', event => {
          let label = '';
          try {
            const doc = (globalThis as unknown as { document: { querySelector(selector: string): { contentDocument?: { querySelector(selector: string): { innerText?: string } | null } } | null } }).document;
            const frame = doc.querySelector('#goftino_w');
            label = frame?.contentDocument?.querySelector('#box-header')?.innerText || '';
          } catch { /* Cross-origin widgets remain unclassified. */ }
          const detail = event.detail && typeof event.detail === 'object' ? event.detail : {};
          win.__bridgeGoftinoEvent('received', { ...detail, bridgeResponderLabel: label });
        });
      });
      this.installed = true;
    }
    // Goftino's SDK appears before its iframe is ready: on some sites open()
    // and setUser() throw ("openbigwin is not a function") for a few seconds.
    // Retry each on its own; if open() never works, the launcher click in the
    // DOM adapter below opens the widget instead.
    // The loop runs here, not in the page: the worker runs through tsx, which
    // wraps a named function in a `__name` helper the page does not have.
    let user = false;
    for (let i = 0; i < 20 && !user; i++) {
      user = await this.page.evaluate(identity => {
        try { (globalThis as unknown as { Goftino: { setUser(value: unknown): void } }).Goftino.setUser({ ...identity, forceUpdate: true }); return true; }
        catch { return false; }
      }, identity);
      if (!user) await new Promise(resolve => setTimeout(resolve, 500));
    }
    // Some sites hide Goftino's frame with their own CSS and open it only from
    // their own button (3gaam.com, ageniz.com, 2026-12-18: display:none, so
    // open() changes nothing a visitor sees). Show it, as that button would,
    // before opening it: opened while hidden, it stays a bare launcher.
    await this.showFrame();
    for (let i = 0; i < 16; i++) {
      const opened = await this.page.evaluate(() => {
        try { (globalThis as unknown as { Goftino: { open(): void } }).Goftino.open(); return true; }
        catch { return false; }
      });
      if (opened) break;
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    await this.showFrame();
    // The identity is what the site's team sees; never send anonymously.
    if (!user) throw new Error('identity_required');
    await this.startForm(identity);
    if (this.offline) return;
    await new DomAdapter(this.page, this.selectors).prepare(identity);
    // Only a visible message box takes a message (see startForm).
    const composer = this.page.frameLocator(this.selectors.frame!).locator(this.selectors.root!).locator(this.selectors.composer!);
    if (!await composer.isVisible().catch(() => false)) throw new Error('composer_unavailable');
  }
  /**
   * Some Goftino widgets ask for contact details before the chat starts
   * (#startformbox, button #send_form_start), usually a mobile number. Fill it
   * from the bridge identity, like a visitor would. With every operator away,
   * Goftino shows only its offline contact form (#send_form_offline) and no
   * message box: see offlineForm.
   */
  private async startForm(identity: BridgeIdentity) {
    const root = this.page.frameLocator(this.selectors.frame!).locator(this.selectors.root!);
    const composer = root.locator(this.selectors.composer!);
    for (let i = 0; i < 12; i++) {
      if (await composer.isVisible().catch(() => false)) return;
      if (await root.locator('#send_form_start').isVisible().catch(() => false)) break;
      if (await root.locator('#send_form_offline').isVisible().catch(() => false)) { await this.offlineForm(identity); return; }
      // A mobile number checked with an SMS code (seen on abzi24.com:
      // #form_auth, #send_form_auth): the code cannot be received here.
      if (await root.locator('#send_form_auth').isVisible().catch(() => false)) throw new Error('verification_required');
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    // The site closed its chat and left only a notice, no message box and no
    // form (seen on account4all.ir: «... با پشتیبانی تلگرام در ارتباط باشید»).
    if (!await composer.isVisible().catch(() => false) && !await root.locator('#send_form_start').isVisible().catch(() => false)
      && await root.locator('#offline_text').isVisible().catch(() => false)) throw new Error('widget_offline');
    const form = root.locator('#startformbox');
    if (!await root.locator('#send_form_start').isVisible().catch(() => false)) return;
    const fields = form.locator('input.goftino_field, textarea.goftino_field, select.goftino_field');
    const count = await fields.count();
    for (let i = 0; i < count; i++) {
      const field = fields.nth(i);
      if (!await field.isVisible().catch(() => false)) continue;
      const hint = [await field.getAttribute('placeholder'), await field.getAttribute('name'), await field.getAttribute('type'), await field.getAttribute('aria-label')]
        .filter(Boolean).join(' ').toLowerCase();
      const value = goftinoFieldValue(hint, identity);
      if (value === null) {
        if (await field.getAttribute('required') !== null || await field.getAttribute('aria-required') === 'true') throw new Error('identity_required');
        continue;
      }
      if (!value) throw new Error('identity_required');
      await typeLikeVisitor(field, value);
    }
    await pickDepartments(form);
    await root.locator('#send_form_start').click({ timeout: 5000 });
    // Goftino checks the form on its own key events: a value pasted in at once
    // (fill) leaves the form where it was and the message box hidden. Never go
    // on to a hidden box: a message written there is lost, and the send would
    // read as uncertain. Not opened: nothing was sent, the site failed.
    for (let i = 0; i < 20; i++) {
      if (await composer.isVisible().catch(() => false)) return;
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    throw new Error('composer_unavailable');
  }
  /**
   * With every operator away, Goftino shows only a contact form (name, phone,
   * a description field) that the site's team reads later. Owner, 2026-12-18:
   * "send in any case": the contact details are typed here, before anything
   * can leave, and the campaign's message goes in the form's message field in
   * send(). A form without such a field cannot carry a message:
   * `widget_offline`. A required field we cannot fill: `identity_required`.
   */
  private async offlineForm(identity: BridgeIdentity) {
    const root = this.page.frameLocator(this.selectors.frame!).locator(this.selectors.root!);
    const all = root.locator('input.goftino_field, textarea.goftino_field');
    const fields: { field: Locator; hint: string }[] = [];
    const count = await all.count();
    for (let i = 0; i < count; i++) {
      const field = all.nth(i);
      if (!await field.isVisible().catch(() => false)) continue;
      fields.push({ field, hint: [await field.getAttribute('placeholder'), await field.getAttribute('name'), await field.getAttribute('aria-label')]
        .filter(Boolean).join(' ').toLowerCase() });
    }
    // Nothing is typed unless the form can carry the message.
    const message = fields.find(item => goftinoMessageField(item.hint));
    if (!message) throw new Error('widget_offline');
    const values: { field: Locator; value: string }[] = [];
    for (const { field, hint } of fields) {
      if (field === message.field) continue;
      const value = goftinoFieldValue(hint, identity);
      if (value === null || value === GOFTINO_FORM_GREETING) {
        if (await field.getAttribute('required') !== null || await field.getAttribute('aria-required') === 'true') throw new Error('identity_required');
        continue;
      }
      if (!value) throw new Error('identity_required');
      values.push({ field, value });
    }
    for (const { field, value } of values) await typeLikeVisitor(field, value);
    await pickDepartments(root);
    this.offline = message.field;
  }
  private async sendOffline(field: Locator, body: string) {
    const root = this.page.frameLocator(this.selectors.frame!).locator(this.selectors.root!);
    const limit = Number(await field.getAttribute('maxlength'));
    if (limit > 0 && body.length > limit) throw new Error('message_too_long');
    // A long message is set at once, then a key press lets Goftino see it.
    await field.click({ timeout: 5000 });
    await field.fill(body, { timeout: 5000 });
    await field.press('End', { timeout: 5000 });
    await field.press('Space', { timeout: 5000 });
    await field.press('Backspace', { timeout: 5000 });
    const button = root.locator('#send_form_offline');
    await button.click({ timeout: 5000 });
    // Sent: Goftino takes the form away. Still there: not confirmed.
    for (let i = 0; i < 20; i++) {
      if (!await button.isVisible().catch(() => false)) return true;
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    return false;
  }
  async send(body: string) {
    if (this.offline) return this.sendOffline(this.offline, body);
    const root = this.page.frameLocator(this.selectors.frame!).locator(this.selectors.root!);
    const composer = root.locator(this.selectors.composer!);
    if (await root.count() !== 1 || await composer.count() !== 1 || !await composer.isEditable()) throw new Error('composer_unavailable');
    const limit = Number(await composer.getAttribute('maxlength'));
    if (limit > 0 && body.length > limit) throw new Error('message_too_long');
    const before = this.sent.get(body) || 0;
    await composer.fill(body, { timeout: 5000 });
    if (this.selectors.send) {
      const send = root.locator(this.selectors.send);
      if (await send.count() !== 1 || !await send.isEnabled()) throw new Error('send_unavailable');
      await send.click({ timeout: 5000 });
    } else { await composer.press('Enter', { timeout: 5000 }); }
    // A bubble alone may be optimistic. Require the visitor-send event,
    // matching this message; incoming events never confirm an outbound send.
    for (let i = 0; i < 20; i++) {
      if ((this.sent.get(body) || 0) > before) return true;
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    return false;
  }
  /**
   * Goftino's events never replay old messages after a reload, so a visit
   * reads the widget's message list instead: older messages are loaded with
   * its own button, then every bubble from the site's side (`.dc-msg.right`)
   * except Goftino's own forms and offline notice. Null when the list cannot
   * be read (a cross-origin widget) or shows no message; then the events are
   * used.
   */
  async history(): Promise<RemoteMessage[] | null> {
    const root = this.page.frameLocator(this.selectors.frame!).locator(this.selectors.root!);
    const chatbox = root.locator('#chatbox');
    if (await chatbox.count().catch(() => 0) !== 1) return null;
    for (let i = 0; i < 5; i++) {
      const older = chatbox.locator('button.load-older');
      if (await older.count().catch(() => 0) !== 1 || !await older.isVisible().catch(() => false)) break;
      await older.click({ timeout: 3000 }).catch(() => {});
      await new Promise(resolve => setTimeout(resolve, 1200));
    }
    const read = await chatbox.evaluate(node => {
      const box = node as unknown as { ownerDocument: { querySelector(selector: string): { innerText?: string } | null }; querySelectorAll(selector: string): ArrayLike<{
        id: string; className: string; querySelector(selector: string): { innerText?: string; textContent: string | null; getAttribute(name: string): string | null } | null } > };
      const header = box.ownerDocument.querySelector('#box-header')?.innerText || '';
      // Only what the site wrote after the visitor's first message is a reply.
      let visitorSeen = false;
      const all = Array.from(box.querySelectorAll('.dc-msg'));
      return { header, rendered: all.length, items: all.filter(item => {
        const cls = ` ${String(item.className)} `;
        if (cls.includes(' left ')) { visitorSeen = true; return false; }
        return visitorSeen && cls.includes(' right ') && !item.id && !/ (form_\S*|type_offline) /.test(cls);
      }).map(item => {
        const text = item.querySelector('.dc-text');
        return { date: text?.getAttribute('data-date') || '', body: (text?.innerText ?? text?.textContent ?? '').trim() };
      }) };
    }).catch(() => null);
    // Nothing rendered (yet): the live events are the source.
    if (!read || !read.rendered) return null;
    const label = explicitAiResponder(read.header);
    return read.items.filter(item => item.body).slice(-200).map(item => ({
      key: `goftino:h:${item.date}:${createHash('sha256').update(item.body).digest('hex').slice(0, 16)}`,
      body: item.body.slice(0, 4000), ...(label ? { aiLabel: label } : {}),
    }));
  }
  private fromHistory = false;
  async receive() {
    const history = await this.history();
    this.fromHistory = history !== null;
    return history ?? this.messages.slice(0, 200);
  }
  acknowledge(count: number) { if (!this.fromHistory) this.messages.splice(0, count); }
}

/**
 * Runs in the page (an arrow function: tsx wraps named functions in a helper
 * the page lacks). Adds Goftino's widget script when the page carries
 * Goftino's loader but the loader never ran. True when it added it.
 */
export const goftinoLoaderFallback = () => {
  const win = globalThis as unknown as { Goftino?: unknown; document: { scripts: ArrayLike<{ src: string; textContent: string | null }>;
    createElement(tag: string): { src: string; async: boolean }; head: { appendChild(node: unknown): void } | null } };
  if (win.Goftino) return false;
  const scripts = Array.from(win.document.scripts);
  if (scripts.some(script => /^https:\/\/www\.goftino\.com\/widget\//.test(script.src))) return false;
  const loader = scripts.map(script => script.textContent || '').find(text => text.includes('goftino.com/') && text.includes('widget/'));
  const id = loader?.match(/\bi\s*=\s*["']([A-Za-z0-9]{4,16})["']/)?.[1];
  if (!id || !win.document.head) return false;
  const script = win.document.createElement('script');
  script.async = true;
  script.src = `https://www.goftino.com/widget/${id}`;
  win.document.head.appendChild(script);
  return true;
};

/** The loop step after which a page without any widget trace gives up. */
export const WIDGET_TRACE_CHECK = 16;
/** Any sign of a chat widget this worker knows, or of a tag manager that may add one. */
export const pageHasWidgetTrace = () => {
  const g = globalThis as unknown as { document: { documentElement: { outerHTML: string } }; Goftino?: unknown; Raychat?: unknown; $crisp?: unknown; Tawk_API?: unknown; smartsupp?: unknown; google_tag_manager?: unknown };
  if (g.Goftino || g.Raychat || g.$crisp || g.Tawk_API || g.smartsupp || g.google_tag_manager) return true;
  return /goftino|raychat|crisp\.chat|gapify|chatwoot|mu\.chat|muchat|tawk\.to|smartsupp|googletagmanager\.com\/gtm\.js|data-home-action|widget\/loader/i.test(g.document.documentElement.outerHTML);
};

// Automatic visits must not silently pick the first SDK on multi-widget sites.
// The resolved adapter goes through the same checks as an explicit selection.
async function resolveRespokProvider(page: Page, allowed: readonly BridgeAllowedProvider[], timeoutMs: number) {
  const deadline = Date.now() + timeoutMs;
  let blocked = false;
  let previous: BridgeAllowedProvider | undefined;
  let step = 0;
  do {
    step++;
    if (step === 3 || step === 18) {
      await page.mouse.move(60, 80).catch(() => {});
      await page.mouse.wheel(0, 350).catch(() => {});
    }
    const [sdk, crisp, existing] = await Promise.all([
      page.evaluate(detectInternationalProviders),
      hasRespokCrisp(page),
      page.evaluate(() => {
        const w = globalThis as unknown as { Tawk_API?: {maximize?():void}; $chatwoot?: {toggle?():void}; smartsupp?: unknown };
        return [typeof w.Tawk_API?.maximize === 'function' && 'tawk-to', typeof w.$chatwoot?.toggle === 'function' && 'chatwoot',
          typeof w.smartsupp === 'function' && 'smartsupp'].filter(Boolean) as string[];
      }),
    ]);
    const detected = [...sdk, ...existing, ...(crisp ? ['crisp'] : [])].filter(isInternationalBridgeProvider);
    const matches = detected.filter(id => allowed.includes(id));
    if (matches.length > 1) throw new Error('ambiguous_widget');
    if (matches.length === 1 && previous === matches[0]) return matches[0];
    previous = matches[0];
    blocked ||= detected.length > matches.length;
    await new Promise(resolve => setTimeout(resolve, Math.min(400, Math.max(0, deadline - Date.now()))));
  } while (Date.now() < deadline);
  if (blocked) throw new Error('provider_not_allowed');
  if (allowed.includes('tidio')) {
    const issue = await tidioLoadIssue(page);
    if (issue) throw new Error(issue);
  }
  throw new Error('widget_not_found');
}

export async function makeAdapter(page: Page, provider: BridgeProvider, selectors: BridgeSelectors, allowed: readonly BridgeAllowedProvider[] | undefined = undefined,
  options: WidgetVisitOptions = {}): Promise<BridgeAdapter> {
  const identified = (adapter: BridgeAdapter, kind: BridgeAllowedProvider) => Object.assign(adapter, { provider: kind });
  if (options.respok) {
    allowed = (allowed ?? internationalBridgeProviders).filter(isInternationalBridgeProvider);
    if (!allowed.length) throw new Error('provider_not_allowed');
    if (provider === 'auto') provider = await resolveRespokProvider(page, allowed, options.timeoutMs ?? 20000);
  } else if (isInternationalWorkerProvider(provider)) throw new Error('provider_not_allowed');
  allowed ??= bridgeProviders;
  if (!allowed.length || (provider !== 'auto' && !allowed.includes(provider))) throw new Error('provider_not_allowed');
  if (options.respok && (isInternationalWorkerProvider(provider) || provider === 'crisp')) {
    // Some embeds wait for the first visitor interaction to start loading.
    // Do this before binding to the SDK's document, without clicking any page controls.
    await page.mouse.move(60, 80, { steps: 4 }).catch(() => {});
    await page.mouse.wheel(0, 320).catch(() => {});
  }
  if (options.respok && isInternationalWorkerProvider(provider)) return makeInternationalAdapter(page, provider, options);
  if (options.respok && provider === 'crisp') return makeRespokCrispAdapter(page, options);
  let blocked = false;
  const tawkOnly = options.respok && provider === 'tawk-to';
  const deadline = Date.now() + (options.timeoutMs ?? 35_000);
  let tawkTrace = false;
  if (provider === 'custom') return identified(new DomAdapter(page, selectors), 'custom');
  // Many sites load their chat widget only on a visitor's first interaction
  // (mouse move or scroll), like a person who moves and scrolls the page.
  // Scroll with the wheel, never by clicking, then return to the top.
  const nudge = async (step: number) => {
    await page.mouse.move(10 + step * 37, 10 + step * 23, { steps: 4 }).catch(() => {});
    await page.mouse.wheel(0, 700).catch(() => {});
    await new Promise(resolve => setTimeout(resolve, 300));
    await page.mouse.wheel(0, 1400).catch(() => {});
    await new Promise(resolve => setTimeout(resolve, 300));
    await page.evaluate(() => (globalThis as unknown as { scrollTo(x: number, y: number): void }).scrollTo(0, 0)).catch(() => {});
  };
  await page.mouse.move(0, 0);
  await page.mouse.move(1, 1);
  // Wait for lazy-loaded widgets instead of reporting unsupported while the
  // site's initial HTML is still being rendered.
  for (let i = 0; i < 40 && (!tawkOnly || Date.now() < deadline); i++) {
    if (i === 2 || i === 10 || i === 22) await nudge(i);
    if (tawkOnly) {
      // An earlier SDK in detectFrameWidget's list must not mask the requested provider.
      const state = await tawkState(page).catch(() => null);
      if (state?.ready) return identified(new FrameWidgetAdapter(page, 'tawk-to', options), 'tawk-to');
      tawkTrace ||= !!state?.trace;
      if (i === WIDGET_TRACE_CHECK && !tawkTrace && !await page.evaluate(pageHasWidgetTrace).catch(() => true)) break;
      await new Promise(resolve => setTimeout(resolve, Math.min(500, Math.max(0, deadline - Date.now()))));
      continue;
    }
    // Goftino's loader adds its widget only on the page's load event, which
    // never fires on a page with a hanging resource (seen on 3030pc.ir). Do
    // what the loader would do then: add its widget script, once.
    if (i === 12 && (provider === 'auto' || provider === 'goftino')) await page.evaluate(goftinoLoaderFallback).catch(() => false);
    // By then (about 12 s, after two nudges and the loader fallback) a page
    // with no trace of any chat widget has none: say so now instead of
    // waiting out the rest (about 15 s more). A page with Google Tag Manager
    // waits on, since its tags may still add a widget.
    if (i === WIDGET_TRACE_CHECK && !await page.evaluate(pageHasWidgetTrace).catch(() => true)) break;
    // Goftino answers a widget of an inactive account with an error comment
    // and no widget (seen on 2ham2.com: goftino_comment="Error-0").
    if (provider === 'auto' || provider === 'goftino') {
      const comment = await page.evaluate(() => (globalThis as unknown as { goftino_comment?: unknown }).goftino_comment).catch(() => undefined);
      if (typeof comment === 'string' && /^error/i.test(comment) && !await page.locator('#goftino_w').count()) throw new Error('widget_disabled');
    }
    if ((provider === 'auto' || provider === 'goftino') && await page.evaluate(() => {
      const sdk = (globalThis as unknown as { Goftino?: { open?: unknown } }).Goftino;
      return typeof sdk?.open === 'function';
    }) && await page.locator(selectors.frame || '#goftino_w').count() === 1) {
      if (allowed.includes('goftino')) return identified(new GoftinoAdapter(page, selectors), 'goftino');
      blocked = true;
    }
    if ((provider === 'auto' || provider === 'raychat') && await page.evaluate(() => {
      const sdk = (globalThis as unknown as { Raychat?: { sendMessage?: unknown } }).Raychat;
      return typeof sdk?.sendMessage === 'function';
    })) {
      if (allowed.includes('raychat')) return identified(new RaychatAdapter(page), 'raychat');
      blocked = true;
    }
    if ((provider === 'auto' || provider === 'crisp') && await page.evaluate(() => Boolean((globalThis as unknown as { $crisp?: unknown }).$crisp))) {
      if (allowed.includes('crisp')) return identified(new CrispAdapter(page), 'crisp');
      blocked = true;
    }
    const framed = await page.evaluate(detectFrameWidget).catch(() => null);
    if (framed && (provider === 'auto' || provider === framed)) {
      if (allowed.includes(framed)) return identified(new FrameWidgetAdapter(page, framed, options), framed);
      blocked = true;
    }
    if (provider === 'auto' || provider === 'webyar') {
      for (const frame of page.frames()) {
        if (await frame.locator('.shell [data-home-action="chat"], .shell [data-msg-input], .shell .launcher').count()) {
          if (allowed.includes('webyar')) return identified(new WebyarAdapter(page, { ...webyar, ...selectors }), 'webyar');
          blocked = true;
        }
      }
    }
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  if (tawkOnly) {
    if (await hasOtherChat(page)) throw new Error('widget_provider_mismatch');
    throw new Error(tawkTrace ? 'widget_load_timeout' : 'widget_not_found');
  }
  throw new Error(blocked ? 'provider_not_allowed' : 'unsupported_widget');
}
