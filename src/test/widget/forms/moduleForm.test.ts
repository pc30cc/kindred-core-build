/**
 * The form module itself (public/widget/runtime-form.js, SHIPPED), alone in a
 * shadow root as Core mounts it: what every kind of field gives back, what is
 * said when it is wrong, and what a screen reader and a keyboard meet.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { FORM_WORDS } from '../../../../shared/widgetFormWords';
import type { PublicFormField } from '../../../../shared/widgetForms';

const SOURCE = readFileSync(resolve(process.cwd(), 'public/widget/runtime-form.js'), 'utf8');
type Ui = {
  node: HTMLElement; values: () => Record<string, unknown>; check: () => boolean; waiting: () => boolean;
  set: (to: Record<string, unknown>) => void; focus: () => void; destroy: () => void;
};
type Upload = (file: File, done: (error: string, id?: string) => void) => () => void;
let root: ShadowRoot;
beforeEach(() => {
  document.body.innerHTML = '';
  new Function(SOURCE).call(window);
  const host = document.body.appendChild(document.createElement('div'));
  root = host.attachShadow({ mode: 'open' });
});
afterEach(() => { vi.restoreAllMocks(); });

const field = (over: Partial<PublicFormField> & Pick<PublicFormField, 'type'>): PublicFormField => ({ id: 'f', label: 'Question', required: false, ...over });
function mount(fields: PublicFormField[], o: Record<string, unknown> = {}): Ui {
  const locale = (o.locale as string) || 'en';
  const ui = (window as unknown as { __gs_mod_form: { create: (x: unknown) => Ui } }).__gs_mod_form.create({
    form: { id: 'form-1', revision: 1, title: 'A few questions', intro: '', fields },
    words: FORM_WORDS[locale as 'en' | 'fa' | 'tr'], locale, dir: locale === 'fa' ? 'rtl' : 'ltr', intl: { fa: 'fa-IR', tr: 'tr-TR' }[locale] || 'en-US',
    file: { maxMb: 5, accept: 'image/png' }, onChange: () => {}, onSubmit: () => {}, ...o,
  });
  root.appendChild(ui.node);
  return ui;
}
const all = <T extends Element = HTMLInputElement>(sel: string) => [...root.querySelectorAll<T>(sel)];
const type = (el: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement, value: string) => {
  el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
};
const W = FORM_WORDS.en;

describe('what a field gives', () => {
  it('text, address, number, choices, ticks: each in the server\'s form, and an empty one not at all', () => {
    const options = [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }];
    const ui = mount([
      field({ id: 't', type: 'short_text' }), field({ id: 'l', type: 'long_text' }), field({ id: 'e', type: 'email' }), field({ id: 'p', type: 'phone' }),
      field({ id: 'd', type: 'dropdown', options }), field({ id: 'r', type: 'radio', options }), field({ id: 'm', type: 'multi_select', options }), field({ id: 'c', type: 'checkbox' }),
    ]);
    expect(ui.values()).toEqual({ c: false });
    type(all('input[id$="-t"]')[0], ' hello ');
    type(all<HTMLTextAreaElement>('textarea')[0], 'two\nlines');
    type(all('input[type="email"]')[0], 'a@example.com');
    type(all('input[type="tel"]')[0], '۰۹۱۲ ۳۴۵ ۶۷۸۹');
    type(all<HTMLSelectElement>('select')[0], 'b');
    all('input[type="radio"]')[0].click();
    all('input[type="checkbox"]').slice(0, 2).forEach((b) => b.click());
    all('input[type="checkbox"]')[2].click();
    expect(ui.check()).toBe(true);
    expect(ui.values()).toMatchObject({ t: 'hello', l: 'two\nlines', e: 'a@example.com', d: 'b', r: 'a', m: ['a', 'b'], c: true });
    // Persian digits reach the server as digits.
    expect(String(ui.values().p).replace(/\D/g, '')).toBe('09123456789');
  });

  it('a date is asked in the language\'s calendar and given as ISO: Jalali in Persian', () => {
    const ui = mount([field({ id: 'day', type: 'date' })], { locale: 'fa' });
    const [day, year] = all('fieldset input');
    const month = all<HTMLSelectElement>('fieldset select')[0];
    expect([...month.options].map((o) => o.textContent)).toContain('فروردین');
    type(day, '۱'); type(month, '1'); type(year, '۱۴۰۵');
    expect(ui.check()).toBe(true);
    expect(ui.values()).toEqual({ day: '2026-03-21' });
    // 30 Esfand of a year without one is said to be wrong, never moved.
    type(day, '30'); type(month, '12'); type(year, '1405');
    expect(ui.check()).toBe(false);
    expect(root.textContent).toContain(FORM_WORDS.fa.dateInvalid);
    type(year, '1403');
    expect(ui.check()).toBe(true);
    expect(ui.values()).toEqual({ day: '2025-03-20' });
  });

  it('a Gregorian date elsewhere, held to its range', () => {
    const ui = mount([field({ id: 'day', type: 'date', range: 'past' })]);
    const [a, b] = all('fieldset input');
    const month = all<HTMLSelectElement>('fieldset select')[0];
    const year = a.id.includes('year') || a.className.includes('year') ? a : b;
    const day = year === a ? b : a;
    type(day, '29'); type(month, '2'); type(year, '2023');
    expect(ui.check()).toBe(false);
    type(year, '2024');
    expect(ui.check()).toBe(true);
    expect(ui.values()).toEqual({ day: '2024-02-29' });
    type(year, '2096');
    expect(ui.check()).toBe(false);
    expect(root.textContent).toContain(W.date_past_only);
  });

  it('a wish to be reached by e-mail or phone needs the address, from here or from the form beside it', () => {
    let has: Record<string, string> = {};
    const ui = mount([field({ id: 'how', type: 'contact_preference' })], { has: () => has });
    all('input[type="radio"]').find((r) => r.value === 'email')!.click();
    expect(ui.check()).toBe(false);
    expect(root.textContent).toContain(W.contact_missing);
    has = { email: 'a@example.com' };
    expect(ui.check()).toBe(true);
    expect(ui.values()).toEqual({ how: 'email' });
  });
});

describe('a file', () => {
  const pick = (size = 10, kind = 'image/png') => {
    const input = all('input[type="file"]')[0];
    const file = new File([new Uint8Array(size)], 'a.png', { type: kind });
    Object.defineProperty(input, 'files', { value: [file], configurable: true });
    input.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const press = (label: string) => all<HTMLButtonElement>('button').find((b) => b.textContent === label && !b.hidden)!.click();

  it('waits, fails without taking the other answers, is tried again, and is removed', () => {
    const uploads: Array<(error: string, id?: string) => void> = [];
    const stop = vi.fn();
    const onUpload: Upload = (_file, done) => { uploads.push(done); return stop; };
    const ui = mount([field({ id: 't', type: 'short_text' }), field({ id: 'doc', type: 'attachment', required: true })], { onUpload });
    type(all('input[id$="-t"]')[0], 'kept');
    expect(ui.check()).toBe(false);
    pick();
    expect(ui.waiting()).toBe(true);
    uploads[0]('fileFailed');
    expect(ui.waiting()).toBe(false);
    expect(root.textContent).toContain(W.fileFailed);
    expect(ui.check()).toBe(false);
    press(W.fileRetry);
    uploads[1]('', 'att-9');
    expect(ui.check()).toBe(true);
    expect(ui.values()).toEqual({ t: 'kept', doc: 'att-9' });
    press(W.fileRemove);
    expect(ui.values()).toEqual({ t: 'kept' });
  });

  it('too large is said before anything is uploaded', () => {
    const onUpload = vi.fn();
    mount([field({ id: 'doc', type: 'attachment' })], { onUpload });
    pick(6 * 1024 * 1024);
    expect(onUpload).not.toHaveBeenCalled();
    expect(root.textContent).toContain(W.fileTooLarge.replace('{max}', '5'));
  });
});

describe('read out and used by keyboard', () => {
  it('every control has its name, its help and its error; the first wrong one takes the focus', () => {
    const ui = mount([
      field({ id: 'ok', type: 'short_text' }), field({ id: 'a', type: 'short_text', label: 'City', required: true, help: 'Where you live' }),
      field({ id: 'r', type: 'radio', label: 'Size', required: true, options: [{ id: 's', label: 'Small' }, { id: 'l', label: 'Large' }] }),
    ]);
    const city = all('input[id$="-a"]')[0];
    expect(root.querySelector(`label[for="${city.id}"]`)!.textContent).toBe('City');
    expect(root.querySelector('fieldset legend')!.textContent).toBe('Size');
    expect(city.getAttribute('aria-required')).toBe('true');
    // Optional is said in words.
    expect(root.querySelector(`label[for$="-ok"]`)!.textContent).toContain(W.optional);
    expect(ui.check()).toBe(false);
    expect(root.activeElement).toBe(city);
    const described = city.getAttribute('aria-describedby')!.split(' ').map((id) => root.getElementById(id)!.textContent);
    expect(described).toEqual(expect.arrayContaining(['Where you live', W.field_required]));
    expect(city.getAttribute('aria-invalid')).toBe('true');
    const alerts = () => all<HTMLElement>('[role="alert"]').filter((n) => n.textContent && n.style.visibility !== 'hidden').map((n) => n.textContent);
    expect(alerts()).toEqual([W.errors]);
    // Put right, it is no longer wrong; the line over the fields goes with the last of them, and is back with the next one.
    type(city, 'Yazd');
    expect(city.hasAttribute('aria-invalid')).toBe(false);
    expect(alerts()).toEqual([W.errors]);
    all('input[type="radio"]')[0].click();
    expect(all('[aria-invalid]')).toEqual([]);
    expect(alerts()).toEqual([]);
    type(city, '');
    expect(ui.check()).toBe(false);
    expect(alerts()).toEqual([W.errors]);
    type(city, 'Yazd');
    expect(ui.check()).toBe(true);
    expect(alerts()).toEqual([]);
  });

  it('Enter sends from a line and not from a text area; with its own button the form checks first', () => {
    const onSubmit = vi.fn();
    mount([field({ id: 'a', type: 'short_text', required: true }), field({ id: 'l', type: 'long_text' })], { onSubmit, actions: { submit: 'Send' } });
    const line = all('input[id$="-a"]')[0];
    const enter = (el: Element) => el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    enter(line);
    expect(onSubmit).not.toHaveBeenCalled();
    type(line, 'x');
    enter(all<HTMLTextAreaElement>('textarea')[0]);
    expect(onSubmit).not.toHaveBeenCalled();
    enter(line);
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it('the Enter that ends a word of an input method sends nothing, from any line (Safari marks it by the code 229 alone)', () => {
    const onSubmit = vi.fn();
    mount([field({ id: 'a', type: 'short_text' }), field({ id: 'e', type: 'email' }), field({ id: 'p', type: 'phone' }), field({ id: 'd', type: 'date' })], { onSubmit });
    const lines = all('input');
    expect(lines).toHaveLength(5);
    for (const how of [{ isComposing: true }, { keyCode: 229 }, {}]) {
      for (const el of lines) el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...how }));
      expect(onSubmit).toHaveBeenCalledTimes('isComposing' in how || 'keyCode' in how ? 0 : lines.length);
    }
  });

  it('an agreement starts empty, and its page opens beside, without the opener', () => {
    const ui = mount([field({ id: 'news', type: 'agreement', label: 'Send me news', purpose: 'marketing', url: 'https://shop.test/terms' })]);
    expect(all('input[type="checkbox"]')[0].checked).toBe(false);
    const link = all<HTMLAnchorElement>('a')[0];
    expect([link.href, link.target, link.rel]).toEqual(['https://shop.test/terms', '_blank', expect.stringContaining('noopener')]);
    expect(ui.values()).toEqual({ news: false });
  });

  it('what the owner wrote runs in its own direction, inside lines that start where the widget\'s do', () => {
    const options = [{ id: 'a', label: 'Small (S)' }];
    const words = ['A few questions', 'Order no. (3 digits)', 'On the invoice!', 'Why?', 'Small (S)', 'Terms, please.'];
    mount([
      field({ id: 't', type: 'short_text', label: words[1], help: words[2] }), field({ id: 'r', type: 'radio', label: words[3], options }),
      field({ id: 'd', type: 'dropdown', options }), field({ id: 'c', type: 'agreement', label: words[5] }),
    ], { locale: 'fa' });
    const own = all<HTMLElement>('bdi[dir="auto"]').map((el) => el.textContent);
    for (const text of words) expect(own, text).toContain(text);
    expect(all<HTMLOptionElement>('select option[value="a"]')[0].dir).toBe('auto');
    expect(all<HTMLElement>('label[for], legend').every((el) => !el.dir)).toBe(true);
    expect(root.querySelector<HTMLElement>('.gs-form')!.dir).toBe('rtl');
  });

  it('what the owner wrote is text, never markup', () => {
    mount([field({ id: 'a', type: 'radio', label: '<img src=x onerror=alert(1)>', help: '<b>h</b>', options: [{ id: 'x', label: '<i>o</i>' }, { id: 'y', label: 'y' }] })]);
    expect(root.querySelector('img, b, i')).toBeNull();
    expect(root.textContent).toContain('<img src=x onerror=alert(1)>');
  });
});

it('another language, or another version of the form, keeps what was entered where it still fits', () => {
  const ui = mount([field({ id: 'a', type: 'short_text', label: 'City' }), field({ id: 'day', type: 'date' }), field({ id: 'd', type: 'dropdown', options: [{ id: 'x', label: 'X' }, { id: 'y', label: 'Y' }] })]);
  type(all('input[id$="-a"]')[0], 'Yazd');
  type(all<HTMLSelectElement>('select[id$="-d"]')[0], 'y');
  ui.set({ words: FORM_WORDS.fa, locale: 'fa', dir: 'rtl', intl: 'fa-IR' });
  expect(ui.values()).toEqual({ a: 'Yazd', d: 'y' });
  expect(ui.node.dir).toBe('rtl');
  ui.set({ form: { id: 'form-1', revision: 2, title: '', intro: '', fields: [field({ id: 'a', type: 'short_text' }), field({ id: 'd', type: 'dropdown', options: [{ id: 'x', label: 'X' }] })] }, notice: 'changed' });
  expect(ui.values()).toEqual({ a: 'Yazd' });
  expect(root.querySelector('[role="status"]')!.textContent).toBe('changed');
});

it('a tick belongs to the sentence that was read: other words, another page or another purpose start empty', () => {
  const terms = field({ id: 'ok', type: 'agreement', label: 'I accept the terms', purpose: 'terms', url: 'https://shop.test/terms' });
  const ui = mount([field({ id: 'a', type: 'short_text' }), terms]);
  const shown = (over: Partial<PublicFormField> = {}, form = {}) => ui.set({ form: { id: 'form-1', revision: 1, title: '', intro: '', fields: [field({ id: 'a', type: 'short_text' }), { ...terms, ...over }], ...form } });
  const tick = () => all('input[type="checkbox"]')[0];
  type(all('input[id$="-a"]')[0], 'Yazd');
  for (const over of [{ label: 'I accept the terms and the newsletter' }, { label: 'I accept the terms and the newsletter', url: 'https://shop.test/other' }, { purpose: 'marketing' as const }]) {
    if (!tick().checked) tick().click();
    expect(ui.values()).toEqual({ a: 'Yazd', ok: true });
    shown(over);
    expect(tick().checked, JSON.stringify(over)).toBe(false);
    expect(ui.values()).toEqual({ a: 'Yazd', ok: false });
  }
  // The same sentence in a newer version of the form keeps its tick.
  tick().click();
  shown({ purpose: 'marketing' }, { revision: 2 });
  expect(tick().checked).toBe(true);
});

it('every word sent for a form is read by the widget or by the server that answers it', () => {
  const code = ['public/widget/runtime-form.js', 'public/widget/runtime.js', 'public/widget/runtime-part-forms.js', 'server/services/widget/forms/threadAnswers.ts', 'server/services/widget/forms/submissions.ts']
    .map((file) => readFileSync(resolve(process.cwd(), file), 'utf8')).join('\n');
  expect(Object.keys(FORM_WORDS.en).filter((key) => !new RegExp(`\\b${key}\\b`).test(code))).toEqual([]);
});
