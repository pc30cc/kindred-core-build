import type { Frame, Locator, Page } from '@playwright/test';
import type { BridgeIdentity } from '../../shared/widgetBridge.js';

export interface WidgetVisitOptions {
  respok?: boolean;
  timeoutMs?: number;
  beforeAction?: () => Promise<void>;
}

// A discovery hit or an initialized loader is not evidence that any particular
// iframe belongs to Tawk. Only interact with a recognizable Tawk control.
type TawkWindow = {
  Tawk_API?: { maximize?: () => void; getStatus?: () => string };
  document: { querySelector(selector: string): unknown };
};

export async function tawkState(page: Page) {
  return page.evaluate(() => {
    const w = globalThis as unknown as TawkWindow;
    const sdk = w.Tawk_API;
    let offline = false;
    try { offline = sdk?.getStatus?.() === 'offline'; } catch { /* SDK still initializing */ }
    return {
      ready: typeof sdk?.maximize === 'function',
      trace: !!sdk || !!w.document.querySelector('script[src*="tawk.to/"], iframe[src*="tawk.to/"]'),
      offline,
    };
  });
}

const otherWidget = [
  'iframe[src*="livechatinc.com/"]', 'iframe[src*="livechat.com/"]',
  'iframe[src*="crisp.chat/"]', '.crisp-client', 'iframe#chatwoot_live_chat_widget',
  'iframe[src*="smartsupp.com/"]', 'iframe[title*="Intercom" i]',
].map(selector => selector + ':visible').join(',');

export async function hasOtherChat(page: Page) {
  if (await page.locator(otherWidget).count()) return true;
  // LiveChat can keep its full frame hidden while the local preview shows a form.
  const liveChat = 'iframe#chat-widget:visible, #chat-widget-container iframe#chat-widget-minimized:visible';
  if (await page.locator(liveChat).count() &&
      await page.evaluate(() => !!(globalThis as unknown as { LiveChatWidget?: unknown }).LiveChatWidget)) return true;
  for (const frame of page.frames()) {
    if (frame === page.mainFrame()) continue;
    if (await frame.getByText(/powered by\s*(?:text|livechat|crisp|chatwoot|smartsupp)\b/i).first().isVisible().catch(() => false)) return true;
  }
  return false;
}

const editor = 'textarea.tawk-chatinput-editor:visible';
const panel = '.tawk-chat-panel, .tawk-chat-window, .tawk-layout, .tawk-widget, .tawk-chat, .tawk-conversation';
const formSelector = ':is(' + panel + ') form:visible, form.tawk-form:visible';
const marker = ':is(' + panel + ', .tawk-form, .tawk-chatinput-editor):visible';
const chatAction = /^(?:start (?:a )?(?:new )?chat|new conversation|chat now|chat ngay bây giờ|cùng trò chuyện|bắt đầu trò chuyện|sohbeti başlat|yeni sohbet|iniciar chat|démarrer la discussion|شروع گفتگو)$/iu;

export async function tawkFrames(page: Page) {
  const matches: Frame[] = [];
  for (const frame of page.frames()) {
    if (frame === page.mainFrame() || !/^(?:about:(?:srcdoc|blank)(?:#.*)?$|https:\/\/(?:[a-z0-9-]+\.)*tawk\.to\/)/i.test(frame.url())) continue;
    if (!(await frame.locator(marker).count().catch(() => 0))) continue;
    // A hidden/retired frame can keep its own visible descendants.
    const host = await frame.frameElement().catch(() => null);
    if (!host) continue;
    try { if (await host.isVisible()) matches.push(frame); }
    finally { await host.dispose(); }
  }
  return matches;
}

async function answerIdentityForm(form: Locator, identity: BridgeIdentity, options: WidgetVisitOptions) {
  // Validate the entire form first. Never guess a custom answer, supply login
  // data, tick consent, or submit an offline ticket as a chat.
  if (await form.locator('input[type=password], [autocomplete="one-time-code"], iframe, [data-sitekey]').count()) {
    throw new Error('verification_required');
  }
  if (await form.locator('textarea:visible, select:visible, input:is([type=checkbox],[type=radio],[type=file]), [contenteditable=true]').count()) {
    throw new Error('manual_action_required');
  }
  // Dynamic forms may replace or reorder controls on input. Compare the
  // controls and their labels only, without collecting visitor field values.
  const structure = () => form.evaluate(node => {
    type Control = { tagName: string; type: string; name: string; placeholder: string; innerText: string;
      required: boolean; value: string; getAttribute(k: string): string | null; getClientRects(): { length: number } };
    const el = node as unknown as { querySelectorAll(q: string): ArrayLike<Control> };
    return JSON.stringify(Array.from(el.querySelectorAll('input,button,select,textarea,iframe,[contenteditable],[data-sitekey]'),
      c => [c.tagName, c.type, c.name, c.placeholder, c.required, c.getAttribute('aria-label'), c.getAttribute('autocomplete'),
        c.getClientRects().length > 0, c.tagName === 'BUTTON' ? c.innerText : c.type === 'submit' ? c.value : null]));
  }, undefined, { timeout: 1500 });
  const layout = await structure();
  const fields = form.locator('input:visible:not([type=hidden],[type=submit],[type=button],[type=search])');
  const count = await fields.count();
  if (!count) return false;
  const values: { field: Locator; value: string }[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < count; i++) {
    const field = fields.nth(i);
    const { type, hints, required } = await field.evaluate(node => {
      const input = node as unknown as { type: string; required: boolean; name: string; placeholder: string;
        labels?: ArrayLike<{ textContent?: string }>; getAttribute(key: string): string | null };
      return { type: input.type, required: input.required || input.getAttribute('aria-required') === 'true',
        hints: [input.name, input.placeholder, input.getAttribute('aria-label'), ...Array.from(input.labels ?? [], l => l.textContent)]
          .filter(Boolean).map(hint => (hint || '').toLowerCase().replace(/[_:*\s-]+/g, ' ').trim()) };
    });
    if (type === 'text' && hints.some(h => /search|tìm kiếm|جستجو|buscar|arama|rechercher/.test(h))) {
      if (count === 1) return false;
      throw new Error('manual_action_required');
    }
    if (!['text','email','tel'].includes(type) || hints.some(h => /password|username|user name|login|account|verification|otp|code|order|player id/.test(h))) {
      throw new Error('manual_action_required');
    }
    const kind = type === 'email' || hints.some(h => /^(?:your )?(?:email|e mail)(?: address)?$/.test(h)) ? 'email'
      : type === 'tel' || hints.some(h => /^(?:your )?(?:phone|mobile|telephone|telefon|số điện thoại)(?: number)?$/.test(h)) ? 'phone'
      : hints.some(h => /^(?:your )?(?:(?:full )?name|họ và tên|tên|ad soyad|isim|nombre|nom|نام)$/.test(h)) ? 'name' : null;
    if (!kind || seen.has(kind) || !await field.isEditable()) throw new Error('manual_action_required');
    seen.add(kind);
    const value = identity[kind]?.trim();
    if (!value && required) throw new Error('identity_required');
    if (value) values.push({ field, value });
  }
  const submit = form.locator('button[type=submit]:visible, button:not([type]):visible, input[type=submit]:visible');
  if (!values.length) throw new Error('identity_required');
  if (await submit.count() !== 1) throw new Error('manual_action_required');
  const label = (await submit.evaluate(node => {
    const el = node as unknown as { tagName: string; value: string; innerText: string };
    return el.tagName === 'INPUT' ? el.value : el.innerText;
  })).trim();
  const branded = await form.evaluate(node => (node as unknown as { matches(s: string): boolean }).matches('form.tawk-form'));
  if (!chatAction.test(label) && !(branded && /^(?:start|submit|continue|begin chat|bắt đầu|tiếp tục|başlat|devam et)$/iu.test(label))) {
    throw new Error('manual_action_required');
  }
  await options.beforeAction?.();
  for (const { field, value } of values) {
    if (layout !== await structure()) throw new Error('manual_action_required');
    await field.fill(value, { timeout: 3000 });
  }
  await options.beforeAction?.();
  if (layout !== await structure()) throw new Error('manual_action_required');
  if (!await submit.isEnabled() || await form.locator('input:invalid').count()) throw new Error('identity_required');
  await submit.click({ timeout: 3000 });
  return true;
}

export async function prepareRespokTawk(page: Page, identity: BridgeIdentity, options: WidgetVisitOptions): Promise<Locator> {
  const deadline = Date.now() + (options.timeoutMs ?? 35_000);
  let openedAt = 0;
  let started = false;
  let submitted = false;
  let owned = false;
  do {
    const state = await tawkState(page);
    if (state.ready && !state.offline && !submitted && !started && Date.now() - openedAt > 4000) {
      await page.evaluate(() => (globalThis as unknown as TawkWindow).Tawk_API?.maximize?.()).catch(() => {});
      openedAt = Date.now();
    }
    const frames = await tawkFrames(page);
    owned ||= frames.length > 0;
    if (state.ready && frames.length) {
      if (state.offline) throw new Error('tawk_offline');
      const editors: Locator[] = [];
      const forms: Locator[] = [];
      const starts: Locator[] = [];
      for (const frame of frames) {
        editors.push(...await frame.locator(editor).all());
        if (!submitted) forms.push(...await frame.locator(formSelector).all());
        if (!started && !submitted) {
          const buttons = frame.locator(panel).locator('button:visible:not(form *), [role="button"]:visible:not(form *)');
          starts.push(...await buttons.filter({ hasText: chatAction }).all());
        }
      }
      if (editors.length > 1 || forms.length > 1) throw new Error('ambiguous_widget');
      if (editors.length === 1 && await editors[0].isEditable()) return editors[0];
      if (forms.length) submitted = await answerIdentityForm(forms[0], identity, options);
      if (!submitted && starts.length > 1) throw new Error('ambiguous_widget');
      if (!submitted && starts.length === 1 && await starts[0].isEnabled()) {
        await options.beforeAction?.();
        await starts[0].click({ timeout: 3000 });
        started = true;
      }
    }
    await new Promise(resolve => setTimeout(resolve, Math.min(350, Math.max(0, deadline - Date.now()))));
  } while (Date.now() < deadline);
  if (submitted) throw new Error('prechat_incomplete');
  if (!owned && await hasOtherChat(page)) throw new Error('widget_provider_mismatch');
  const last = await tawkState(page);
  if (last.offline) throw new Error('tawk_offline');
  if (!last.ready) throw new Error('widget_load_timeout');
  throw new Error('composer_unavailable');
}
