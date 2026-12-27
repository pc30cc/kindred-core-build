/**
 * A number typed on any keyboard, in the SHIPPED widget: Persian and Arabic
 * digits, Devanagari, and the full width of a Japanese or Chinese keyboard
 * with its own + and - . Core's forms (runtime.js), the step-by-step pre-chat
 * and the emoji search (runtime-late.js), the workspace's own form
 * (runtime-form.js) and a cart's quantity (runtime-shop.js) take it, and send
 * it in ASCII. The server's places: src/test/text/keyboardDigits.test.ts.
 *
 * @vitest-environment jsdom
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { asciiNumber } from '../../../shared/asciiDigits';
import { FORM_WORDS } from '../../../shared/widgetFormWords';
import { boot, click, flush, key, resetWindow, typeInto } from './coreFeaturesHarness';
import { card, message, pause, press, ShopSite, shown } from './shop/shopHarness';

const read = (p: string) => readFileSync(resolve(process.cwd(), p), 'utf8');
const TYPED = [
  ['Persian', '۰۹۱۲ ۳۴۵ ۶۷۸۹'], ['Arabic', '٠٩١٢ ٣٤٥ ٦٧٨٩'], ['Devanagari', '०९१२ ३४५ ६७८९'],
  ['full-width', '０９１２　３４５　６７８９'], ['full-width with its signs', '０９１２－３４５（６７８９）'], ['with the long vowel for a dash', '0912ー345−6789'],
] as const;
/** What the server makes of a stored phone: its digits. */
const plain = (phone: unknown) => String(phone).replace(/[\s\-().]/g, '');

beforeEach(() => { vi.useRealTimers(); resetWindow(); sessionStorage.clear(); localStorage.clear(); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const asked = (fields: Record<string, unknown>) => ({
  identity_state: 'anonymous', contact: null,
  prechat: { ask_name: false, ask_email: false, ask_phone: true, require_name: false, require_email: false, require_phone: true, timing: 'always', ...fields },
});
async function chat(opts: Parameters<typeof boot>[0]) {
  const h = boot(opts);
  await flush(30);
  h.runtime.setTab('chat');
  await flush(30);
  h.runtime.__test.setConnectionState('online');
  await flush(10);
  return h;
}
const sent = (h: ReturnType<typeof boot>) => h.posts.filter((p) => p.url.endsWith('/api/widget/identity/prechat')).map((p) => p.body.phone);

describe('a phone', () => {
  it.each(TYPED)('%s: the pre-chat form takes it and sends it in ASCII', async (_name, phone) => {
    const h = await chat({ renderer: 'default', identity: asked({}) });
    typeInto(h.q<HTMLInputElement>('[data-prechat="phone"]')!, phone);
    click(h.q('[data-prechat-submit]'));
    await flush(10);
    expect(h.q('[data-err="phone"]')?.textContent || '').toBe('');
    expect(sent(h).map(plain)).toEqual(['09123456789']);
    expect(sent(h)[0]).toBe(asciiNumber(phone)); // one rule with the server
  });

  it.each(TYPED)('%s: so does the step by step', async (_name, phone) => {
    new Function(read('public/widget/presentation-t1-x.js')).call(window);
    new Function(read('public/widget/runtime-late.js')).call(window);
    const h = await chat({ renderer: 't1', identity: asked({}), config: { templateOptions: { prechatMode: 'steps' } } });
    const input = h.q<HTMLInputElement>('[data-prechat-step-input]')!;
    typeInto(input, phone);
    key(input, 'Enter');
    await flush(20);
    expect(sent(h)).toEqual(['+989123456789']);
  });

  it.each(TYPED)('%s: so does the workspace\'s own form', (_name, phone) => {
    const form = mount([{ id: 'p', type: 'phone', label: 'Phone', required: true }]);
    form.type('input[type="tel"]', phone);
    expect(form.ui.check()).toBe(true);
    expect(form.ui.values()).toEqual({ p: asciiNumber(phone) });
    form.type('input[type="tel"]', phone.slice(0, 3));
    expect(form.ui.check()).toBe(false);
  });
});

function mount(fields: unknown[]) {
  new Function(read('public/widget/runtime-form.js')).call(window);
  const root = document.body.appendChild(document.createElement('div')).attachShadow({ mode: 'open' });
  const ui = (window as unknown as { __gs_mod_form: { create: (x: unknown) => { node: HTMLElement; values: () => unknown; check: () => boolean } } }).__gs_mod_form.create({
    form: { id: 'f', revision: 1, title: '', intro: '', fields }, words: FORM_WORDS.en, locale: 'en', dir: 'ltr', intl: 'en-US',
    file: { maxMb: 5, accept: 'image/png' }, onChange: () => {}, onSubmit: () => {},
  });
  root.appendChild(ui.node);
  const type = (sel: string, value: string, at = 0) => {
    const el = root.querySelectorAll<HTMLInputElement>(sel)[at];
    el.value = value;
    for (const kind of ['input', 'change']) el.dispatchEvent(new Event(kind, { bubbles: true }));
  };
  return { ui, type };
}

it.each([['२०२४', '२'], ['２０２４', '２'], ['٢٠٢٤', '٢']])('a day of the year %s', (year, day) => {
  const form = mount([{ id: 'd', type: 'date', label: 'Day', required: true }]);
  // Month, day, year, as English writes them.
  form.type('fieldset select', '3');
  form.type('fieldset input', day, 0);
  form.type('fieldset input', year, 1);
  expect(form.ui.check()).toBe(true);
  expect(form.ui.values()).toEqual({ d: '2024-03-02' });
});

it.each(['۱۲', '１２', '१२'])('a quantity of %s', async (typed) => {
  const site = new ShopSite();
  const h = await shown(site, [message('m1', ['102'])]);
  await press(h, '102', 'add');
  await pause(20);
  const field = card(h, '102').querySelector<HTMLInputElement>('[role="spinbutton"]')!;
  field.value = typed;
  field.dispatchEvent(new Event('input', { bubbles: true }));
  await pause();
  expect(field.getAttribute('aria-valuenow')).toBe('12');
  expect(field.getAttribute('aria-invalid')).not.toBe('true');
});

it('the emoji search finds 💯 by the number in any digits', async () => {
  new Function(read('public/widget/presentation-t1-x.js')).call(window);
  new Function(read('public/widget/runtime-late.js')).call(window);
  const h = await chat({ renderer: 't1', config: { modules: { emoji: 'https://cdn.test/widget/runtime-emoji.0123abcd.js' } } });
  click(h.q('[data-emoji-btn]'));
  await flush(10);
  const field = h.q<HTMLInputElement>('[data-emoji-picker] [data-emoji-search]')!;
  for (const typed of ['۱۰۰', '１００', '१००']) {
    field.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    typeInto(field, typed);
    await flush(10);
    const found = [...h.q('[data-emoji-picker]')!.querySelectorAll('[data-emoji-group]:not([hidden]) [data-emoji]:not([hidden])')].map((b) => b.getAttribute('data-emoji'));
    expect([typed, found]).toEqual([typed, ['💯']]);
  }
});
