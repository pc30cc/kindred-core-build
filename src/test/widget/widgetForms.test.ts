// @vitest-environment node
/** The model of a workspace's own forms (shared/widgetForms.ts): what may be saved, what is asked, what is taken as an answer. */
import { describe, expect, it } from 'vitest';
import {
  FORM_FIELD_TYPES, FORM_ITEM_ID, FORM_LIMITS, cleanFormDocument, formAnswersBody, formDateText, formSaves, isoDate, newFormId,
  publicForm, readFormAnswers, readFormDocument, sensitiveKind, storedFormAnswers, type FormAnswer, type FormDocument, type FormField,
} from '../../../shared/widgetForms';
import { FORM_WORDS } from '../../../shared/widgetFormWords';

let n = 0;
const field = (over: Partial<FormField> = {}): FormField => ({ id: `field${String(++n).padStart(3, '0')}`, type: 'short_text', label: 'Order number', state: 'optional', ...over });
const SIZES = [{ id: 'small001', label: 'S' }, { id: 'large001', label: 'L' }];
const clean = (fields: unknown[], placement: 'prechat' | 'offline' | 'chat' = 'chat') => cleanFormDocument({ title: 'T', intro: '', fields }, placement);
const DEPARTMENTS = [{ id: 'sales', label: 'Sales' }, { id: 'tech', label: 'Technical' }];
const asked = (fields: FormField[], over = {}) => publicForm({ id: 'F', revision: 3, document: { title: '', intro: '', fields } }, { attachments: true, departments: DEPARTMENTS, ...over });
const CONTEXT = { today: '2026-12-26', hasEmail: false, hasPhone: false };
const answer = (f: FormField, value: unknown, context = {}) => readFormAnswers(asked([f]), { [f.id]: value }, { ...CONTEXT, ...context });
const problem = (r: ReturnType<typeof clean>) => (r.ok === false ? [r.problem, r.at] : 'ok');

const taken = (r: ReturnType<typeof readFormAnswers>): FormAnswer[] => (r.ok === false ? [] : r.answers);

describe('a form as it is saved', () => {
  it('takes every type, and gives back only what the type has', () => {
    const fields = FORM_FIELD_TYPES.map((type) => field({ type, label: `About ${type.replace('_', ' ')}`, placeholder: 'e.g.', help: ' two\n words ', options: SIZES, url: 'https://example.test/terms' }));
    const r = clean(fields);
    expect(r.ok).toBe(true);
    const by = Object.fromEntries((r as { value: FormDocument }).value.fields.map((f) => [f.type, f]));
    expect(by.radio.options).toEqual(SIZES);
    expect(by.short_text).toEqual({ id: fields[0].id, type: 'short_text', label: 'About short text', state: 'optional', help: 'two words', placeholder: 'e.g.' });
    expect(by.checkbox).not.toHaveProperty('placeholder');
    expect(by.agreement).toMatchObject({ purpose: 'terms', url: 'https://example.test/terms' });
    expect(by.date.range).toBe('any');
  });

  it('names the field and the part that is wrong', () => {
    const choice = (options: unknown) => problem(clean([field({ type: 'radio', options: options as never })]));
    expect(problem(clean([field({ label: '  ' })]))).toEqual(['label_required', 'label']);
    expect(problem(clean([field({ label: 'x'.repeat(FORM_LIMITS.label + 1) })]))).toEqual(['too_long', 'label']);
    expect(choice([])).toEqual(['options_required', 'options']);
    expect(choice([SIZES[0], SIZES[0]])).toEqual(['duplicate_id', 'options.1']);
    expect(choice([SIZES[0], { id: 'x', label: 'L' }])).toEqual(['invalid', 'options.1']);
    expect(problem(clean([field({ type: 'agreement', url: 'http://example.test' })]))).toEqual(['url_invalid', 'url']);
    expect(problem(clean([field({ type: 'date', saveTo: 'email' })]))).toEqual(['invalid', 'saveTo']);
    expect(problem(clean([field({ type: 'attachment' })], 'prechat'))).toEqual(['type_not_allowed', 'type']);
    const same = field();
    expect(problem(clean([same, same]))).toEqual(['duplicate_id', undefined]);
    expect(problem(clean([field({ type: 'email', saveTo: 'email' }), field({ type: 'email', saveTo: 'email' })]))).toEqual(['duplicate_save_target', 'saveTo']);
    expect(problem(clean([field({ type: 'department' }), field({ type: 'department' })]))).toEqual(['duplicate_field', 'type']);
    expect(problem(clean(Array.from({ length: FORM_LIMITS.fields + 1 }, () => field())))).toEqual(['too_many_fields', undefined]);
    expect(problem(clean([field({ state: 'hidden' })]))).toEqual(['no_fields', undefined]);
    expect(problem(clean([], 'prechat'))).toBe('ok');
  });

  it('never requires an agreement to marketing, and lets only later answers be changed', () => {
    expect(problem(clean([field({ type: 'agreement', purpose: 'marketing', state: 'required' })]))).toEqual(['marketing_required', 'state']);
    const first = (fields: FormField[], placement: 'prechat' | 'offline' | 'chat') => (clean(fields, placement) as { value: FormDocument }).value.fields[0].editable;
    expect(first([field({ editable: true })], 'chat')).toBe(true);
    expect(first([field({ editable: true })], 'prechat')).toBeUndefined();
    expect(first([field({ editable: true })], 'offline')).toBeUndefined();
    expect(first([field({ type: 'agreement', editable: true })], 'chat')).toBeUndefined();
    expect(first([field({ type: 'email', saveTo: 'email', editable: true })], 'chat')).toBeUndefined();
  });

  it.each([
    ['Your password', 'password'], ['şifreniz: şifre', 'password'], ['رمز عبور حساب', 'password'], ['رمز\u200cدوم', 'password'], ['Mot de passe', 'password'],
    ['Credit card number', 'card'], ['CVV2', 'card'], ['شماره کارت', 'card'], ['Kart numarası', 'card'], ['شماره كارت بانكي', 'card'],
    ['National ID', 'national_id'], ['کد ملی', 'national_id'], ['کدملي', 'national_id'], ['TC Kimlik No', 'national_id'],
  ])('refuses to ask for "%s"', (label, kind) => {
    expect(sensitiveKind(label)).toBe(kind);
    expect(problem(clean([field({ label })]))).toEqual(['sensitive_field', 'label']);
  });

  it.each([
    ['Passwords', 'password'], ['PIN', 'password'], ['Your PIN?', 'password'], ['Card security code', 'password'], ['Şifreniz', 'password'], ['Şifrenizi yazın', 'password'],
    ['ŞİFRE', 'password'], ['Parolanız', 'password'], ['Contraseñas', 'password'], ['رمز', 'password'], ['رمز:', 'password'], ['رمزتان را وارد کنید', 'password'], ['رمز کارت', 'password'],
    ['رمز اینترنتی', 'password'], ['کد امنیتی', 'password'], ['Credit cards', 'card'], ['Kart no', 'card'], ['Kart numaranız', 'card'], ['شماره‌ی کارت', 'card'], ['TCKN', 'national_id'],
    ['TC no', 'national_id'], ['T.C. Kimlik No', 'national_id'], ['ID card', 'national_id'], ['Identity number', 'national_id'], ['Your ID number', 'national_id'], ['شماره‌ی ملی', 'national_id'],
  ])('and for "%s"', (label, kind) => { expect(sensitiveKind(label)).toBe(kind); });
  it.each(['رمز تخفیف', 'رمزارز', 'Pin your location', 'Pins and badges', 'Order ID number', 'Şifreleme hizmeti', 'Sipariş no', 'Security camera', 'Spinning class', 'کد تخفیف', 'کد سفارش', 'خدمات ملی'])('but not "%s"', (label) => {
    expect(sensitiveKind(label)).toBeNull();
  });

  it.each(['Order number', 'Business card design', 'شماره سفارش', 'کارت هدیه', 'Passenger name', 'مليت', 'Discard reason', 'Sipariş numarası'])('asks for "%s"', (label) => {
    expect(sensitiveKind(label)).toBeNull();
  });
  it('a sensitive word counts anywhere in the text, but only as a word of its own', () => {
    for (const [text, kind] of [['SSN', 'national_id'], ['your ssn?', 'national_id'], ['(CVV)', 'card'], ['1. otp', 'password'], ['Yeni şifre', 'password']] as const) {
      expect(sensitiveKind(text), text).toBe(kind);
    }
    for (const text of ['Lessons', 'potpie', 'éotp']) expect(sensitiveKind(text), text).toBeNull();
  });

  it('a choice may be called what a question may not, and an advice may name it', () => {
    expect(problem(clean([field({ type: 'radio', label: 'Payment', options: [{ id: 'credit01', label: 'Credit card' }] })]))).toBe('ok');
    expect(problem(clean([field({ help: 'Never write your password here.' })]))).toBe('ok');
  });

  it('reads a stored form without what is not valid in it', () => {
    const good = field();
    expect(readFormDocument({ title: 7, fields: [good, { id: '!' }, good, null] }, 'chat')).toEqual({ title: '', intro: '', fields: [good] });
    expect(readFormDocument(null, 'chat').fields).toEqual([]);
  });

  it('makes ids the model takes', () => {
    expect(newFormId(new Uint8Array([0, 9, 10, 35, 36, 255, 1, 2]))).toMatch(FORM_ITEM_ID);
  });
});

describe('what a visitor is asked', () => {
  it('leaves out what is hidden and what cannot be answered now', () => {
    const fields = [field({ state: 'hidden' }), field({ type: 'attachment', state: 'required' }), field({ type: 'department', state: 'required' }), field()];
    expect(asked(fields).fields.map((f) => f.type)).toEqual(['attachment', 'department', 'short_text']);
    const none = asked(fields, { attachments: false, departments: DEPARTMENTS.slice(0, 1) });
    expect(none.fields.map((f) => f.type)).toEqual(['short_text']);
    // And so nothing left out is ever required.
    expect(readFormAnswers(none, {}, CONTEXT)).toEqual({ ok: true, answers: [] });
  });

  it('asks in the visitor\'s language, by the ids of the translations, and marks contact details', () => {
    const agreed = field({ type: 'agreement', label: 'I agree', purpose: 'terms' });
    const size = field({ type: 'radio', label: 'Size', options: SIZES });
    const name = field({ label: 'Name', saveTo: 'name' });
    const seen: string[] = [];
    const form = asked([agreed, size, name], { text: (item: string, part: string, original: string) => { seen.push(`${item} ${part}`); return `*${original}`; } });
    expect(seen).toEqual([`F.${agreed.id} agreement`, `F.${size.id} label`, `F.${size.id} o.small001`, `F.${size.id} o.large001`, `F.${name.id} label`]);
    expect(form.fields[1].options).toEqual([{ id: 'small001', label: '*S' }, { id: 'large001', label: '*L' }]);
    expect(form.fields.map((f) => f.contact)).toEqual([undefined, undefined, true]);
    // Where an answer is saved is nobody's but the workspace's.
    expect(JSON.stringify(form)).not.toContain('saveTo');
  });
});

describe('what a visitor answers', () => {
  it('takes the digits people type and stores one way of writing', () => {
    expect(answer(field({ type: 'phone' }), '۰۹۱۲ ۳۴۵-۶۷۸۹')).toMatchObject({ ok: true, answers: [{ value: '09123456789' }] });
    expect(answer(field({ type: 'email' }), ' Sara@Example.TEST ')).toMatchObject({ answers: [{ value: 'sara@example.test' }] });
    expect(answer(field({ type: 'date' }), '٢٠٢٦-١٢-٢٦')).toMatchObject({ answers: [{ value: '2026-12-26' }] });
    expect(answer(field({ type: 'long_text' }), ' a\r\nb ')).toMatchObject({ answers: [{ value: 'a\nb' }] });
  });

  it('keeps a choice with the words it was shown in', () => {
    const r = answer(field({ type: 'multi_select', label: 'Sizes', options: SIZES }), ['large001', 'small001', 'large001']);
    expect(r).toMatchObject({ ok: true, answers: [{ label: 'Sizes', value: ['large001', 'small001'], chosen: ['L', 'S'] }] });
    expect(answer(field({ type: 'department' }), 'tech')).toMatchObject({ answers: [{ value: 'tech', chosen: ['Technical'] }] });
  });

  it('says what is wrong with which field', () => {
    const error = (f: FormField, v: unknown, c = {}) => { const r = answer(f, v, c); return r.ok === false ? r.error : 'ok'; };
    const req = { state: 'required' as const };
    expect(error(field(req), '  ')).toBe('field_required');
    expect(error(field(req), 5)).toBe('field_invalid');
    expect(error(field(), 'x'.repeat(FORM_LIMITS.shortText + 1))).toBe('field_too_long');
    expect(error(field({ type: 'email' }), 'a@b')).toBe('field_invalid');
    expect(error(field({ type: 'phone' }), '12')).toBe('field_invalid');
    expect(error(field({ type: 'radio', options: SIZES }), 'other001')).toBe('field_invalid');
    expect(error(field({ type: 'multi_select', options: SIZES, ...req }), [])).toBe('field_required');
    expect(error(field({ type: 'checkbox', ...req }), false)).toBe('field_required');
    expect(error(field({ type: 'agreement', ...req }), undefined)).toBe('field_required');
    expect(error(field({ type: 'attachment' }), '../../etc')).toBe('field_invalid');
    expect(error(field({ type: 'date' }), '2026-02-30')).toBe('field_invalid');
    expect(error(field({ type: 'date', range: 'past' }), '2026-12-27')).toBe('ok');
    expect(error(field({ type: 'date', range: 'past' }), '2026-12-28')).toBe('date_past_only');
    expect(error(field({ type: 'date', range: 'future' }), '2026-12-24')).toBe('date_future_only');
  });

  it('an answer to a question that was not asked is nothing, whatever it is', () => {
    const hidden = field({ state: 'hidden' });
    const r = readFormAnswers(asked([hidden, field({ id: 'constructor'.slice(0, 11) })]), { [hidden.id]: 'x', other001: { a: 1 } }, CONTEXT);
    expect(r).toEqual({ ok: true, answers: [] });
    expect(readFormAnswers(asked([field()]), 'text', CONTEXT)).toEqual({ ok: true, answers: [] });
  });

  it('a box that was left empty is an answer: nothing was agreed to', () => {
    expect(answer(field({ type: 'agreement', purpose: 'marketing', label: 'News' }), undefined)).toMatchObject({ ok: true, answers: [{ value: false, purpose: 'marketing', label: 'News' }] });
  });

  it('wants an address for a reply by e-mail, from wherever it is', () => {
    const preference = field({ type: 'contact_preference' });
    expect(answer(preference, 'email')).toEqual({ ok: false, error: 'contact_missing', field: preference.id });
    expect(answer(preference, 'email', { hasEmail: true }).ok).toBe(true);
    expect(answer(preference, 'chat').ok).toBe(true);
    const mail = field({ type: 'email' });
    expect(readFormAnswers(asked([preference, mail]), { [preference.id]: 'email', [mail.id]: 'a@example.test' }, CONTEXT).ok).toBe(true);
    expect(readFormAnswers(asked([preference, mail]), { [preference.id]: 'phone', [mail.id]: 'a@example.test' }, CONTEXT).ok).toBe(false);
  });

  it('saves what the workspace mapped, and nothing else', () => {
    const fields = [field({ label: 'Name', saveTo: 'name' }), field({ type: 'department', saveTo: 'department' }), field()];
    const r = readFormAnswers(asked(fields), { [fields[0].id]: 'Sara', [fields[1].id]: 'tech', [fields[2].id]: '42' }, CONTEXT);
    expect(formSaves({ title: '', intro: '', fields }, taken(r))).toEqual({ name: 'Sara', department: 'tech' });
  });

  it('reads as text everywhere, a Persian day in the Persian calendar', () => {
    const fields = [field({ type: 'date', label: 'تاریخ خرید' }), field({ type: 'multi_select', label: 'سایز', options: SIZES }), field({ type: 'agreement', label: 'خبرنامه', purpose: 'marketing' })];
    const r = readFormAnswers(asked(fields), { [fields[0].id]: '2026-03-21', [fields[1].id]: ['small001', 'large001'] }, CONTEXT);
    expect(formAnswersBody('سفارش', taken(r), FORM_WORDS.fa, 'fa')).toBe('سفارش\nتاریخ خرید: ۱ فروردین ۱۴۰۵\nسایز: S، L\nخبرنامه: خیر');
    expect(formDateText('2026-03-21', 'ar')).toMatch(/2026|٢٠٢٦/);
    expect(isoDate('1899-12-31')).toBeNull();
  });

  it('keeps of a stored list what is an answer', () => {
    const a = { field: 'x', type: 'date', label: 'L', value: '2026-01-01' };
    expect(storedFormAnswers([a, { ...a, type: 'password' }, { ...a, value: 5 }, null])).toEqual([a]);
    expect(storedFormAnswers('x')).toEqual([]);
  });
});

describe('the platform\'s words', () => {
  it('are there in English, Persian and Turkish, with the same placeholders', () => {
    const holes = (text: string) => (text.match(/\{\w+\}/g) ?? []).join();
    const table: Record<string, Record<string, string>> = FORM_WORDS;
    for (const id of ['fa', 'tr']) {
      expect(Object.keys(table[id])).toEqual(Object.keys(table.en));
      for (const [key, text] of Object.entries(table[id])) {
        expect(text.trim(), `${id}.${key}`).toBeTruthy();
        expect(holes(text), `${id}.${key}`).toBe(holes(table.en[key]));
      }
    }
  });
});
