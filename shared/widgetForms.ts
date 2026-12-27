/**
 * The forms a workspace writes for its widget (docs/visitor-widget/P3A.md):
 * the fields after the pre-chat form's and the leave-a-message form's own
 * (name, e-mail, phone: shared/prechatPolicy.ts), and the forms an operator
 * sends into a chat. One model, one rule for the panel's editor, the server's
 * save, the server's check of an answer and the readable text of it.
 *
 *   document   what the workspace saved: FormDocument, checked strictly on the
 *              save and leniently on every read
 *   public     what a visitor's widget gets: the fields that are asked now, in
 *              the visitor's language; never a hidden one
 *   answers    what is stored: every answer with the label it was asked under,
 *              so that it stays readable after the form changed
 *
 * A field that is not shown is never required and never stored. Passwords,
 * card data and national identity numbers cannot be asked for.
 *
 * Pure: no I/O.
 */
import { asciiNumber } from './asciiDigits.js';
import { cutText } from './cutText.js';
import { publicHttpsUrl } from './publicLink.js';

/** The plan key (server/services/billing/capabilityRegistry.ts): off until a plan turns it on. */
export const ADVANCED_FORMS_KEY = 'advanced_forms';

/** The answer a panel save gives while migration 450 is not applied (409). */
export const FORMS_MIGRATION_REQUIRED = { error: 'forms_migration_required' } as const;

/**
 * prechat   asked with the pre-chat form's own fields (one per workspace)
 * offline   asked with the leave-a-message form's own fields (one per workspace)
 * chat      sent into a conversation, as often as wanted
 */
export const FORM_PLACEMENTS = ['prechat', 'offline', 'chat'] as const;
export type FormPlacement = (typeof FORM_PLACEMENTS)[number];

export const FORM_FIELD_TYPES = [
  'short_text', 'long_text', 'email', 'phone', 'department', 'date', 'radio', 'dropdown',
  'multi_select', 'checkbox', 'agreement', 'contact_preference', 'attachment',
] as const;
export type FormFieldType = (typeof FORM_FIELD_TYPES)[number];

export const FORM_FIELD_STATES = ['required', 'optional', 'hidden'] as const;
export type FormFieldState = (typeof FORM_FIELD_STATES)[number];

/** Where an answer goes besides the submission itself. An address or a number is a claim, as in the pre-chat form. */
export const FORM_SAVE_TARGETS = ['name', 'email', 'phone', 'department'] as const;
export type FormSaveTarget = (typeof FORM_SAVE_TARGETS)[number];

/** `marketing` is never required and never ticked beforehand. */
export const FORM_AGREEMENT_PURPOSES = ['marketing', 'terms'] as const;
export type FormAgreementPurpose = (typeof FORM_AGREEMENT_PURPOSES)[number];

export const CONTACT_PREFERENCES = ['chat', 'email', 'phone'] as const;
export type ContactPreference = (typeof CONTACT_PREFERENCES)[number];

export const FORM_DATE_RANGES = ['any', 'past', 'future'] as const;
export type FormDateRange = (typeof FORM_DATE_RANGES)[number];

export const FORM_LIMITS = {
  /** Forms of placement `chat` in a workspace. */
  chatForms: 20,
  fields: 15,
  options: 20,
  /** Characters. */
  name: 60, title: 80, intro: 300, label: 120, agreement: 300, help: 200, placeholder: 80, option: 80,
  shortText: 200, longText: 2_000, email: 254, phone: 32,
  /** Bytes of a document as JSON (the table's CHECK is 65536). */
  bytes: 32_000,
  /** Hours after a submission in which its visitor may change the answers that allow it. */
  editHours: 24,
} as const;

/** Set once by the panel (newFormId) and kept: answers, drafts and translations name it. */
export const FORM_ITEM_ID = /^[a-z0-9]{6,20}$/;

export interface FormOption { id: string; label: string }

export interface FormField {
  id: string;
  type: FormFieldType;
  /** For `agreement`, the sentence agreed to. */
  label: string;
  state: FormFieldState;
  help?: string;
  placeholder?: string;
  /** radio, dropdown, multi_select. */
  options?: FormOption[];
  saveTo?: FormSaveTarget;
  /** date. */
  range?: FormDateRange;
  /** agreement. */
  purpose?: FormAgreementPurpose;
  /** agreement: an https page. */
  url?: string;
  /** The visitor may change the answer after sending it (`chat` only: the other two leave no form in the thread to change it in). */
  editable?: boolean;
}

export interface FormDocument { title: string; intro: string; fields: FormField[] }

export const EMPTY_FORM_DOCUMENT: Readonly<FormDocument> = Object.freeze({ title: '', intro: '', fields: [] });

const CHOICES: readonly FormFieldType[] = ['radio', 'dropdown', 'multi_select'];
const WITH_PLACEHOLDER: readonly FormFieldType[] = ['short_text', 'long_text', 'email', 'phone', 'dropdown'];
const SAVES: Partial<Record<FormFieldType, FormSaveTarget>> = { short_text: 'name', email: 'email', phone: 'phone', department: 'department' };

export const fieldHasOptions = (type: FormFieldType): boolean => CHOICES.includes(type);
export const fieldHasPlaceholder = (type: FormFieldType): boolean => WITH_PLACEHOLDER.includes(type);
/** What an answer of this type may be saved to, or null. */
export const fieldSaveTarget = (type: FormFieldType): FormSaveTarget | null => SAVES[type] ?? null;
/** A file cannot wait for a conversation, so the pre-chat form has none. */
export const fieldAllowedIn = (type: FormFieldType, placement: FormPlacement): boolean => type !== 'attachment' || placement !== 'prechat';

/** `bytes` are random: `crypto.getRandomValues(new Uint8Array(10))`. */
export function newFormId(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => (b % 36).toString(36)).join('');
}

// ─── What may not be asked ────────────────────────────────────────────────

export type SensitiveKind = 'password' | 'card' | 'national_id';

/** As words of their own: "Lessons" is no SSN, "potpie" no OTP. */
const words = (...patterns: string[]): string => `(?:^|[^\\p{L}])(?:${patterns.join('|')})(?!\\p{L})`;
/** The whole question, where the word alone would be too much ("Pin your location"). */
const alone = (pattern: string): string => `^[^\\p{L}]*(?:(?:enter|your|the|my|card|bank|atm) )*(?:${pattern})[^\\p{L}]*$`;
const SENSITIVE: ReadonlyArray<[SensitiveKind, RegExp]> = ([
  ['password', [
    words(
      'passwords?', 'passcodes?', 'passphrases?', 'otps?', 'one.?time (?:codes?|passwords?)', 'pin (?:codes?|numbers?|no)', 'security codes?', 'seed phrases?', 'private keys?',
      // Turkish says whose it is with an ending; encryption (şifreleme) and "without" (şifresiz) are something else.
      '(?:şifre|sifre|parola)(?!leme|siz)\\p{L}*',
      'passw(?:ort|örter)', 'contraseñas?', 'mots? de passe', 'парол[ьияе]\\p{L}*',
    ),
    alone('pins?'),
    'رمز ?(?:های ?)?(?:عبور|ورود|اول|دوم|یک ?بار|پویا|ایستا|کارت|حساب|اینترنتی|همراه ?بانک|موبایل ?بانک)', words('رمز ?(?:م|ت|تان|شما|خود|خودتان)?(?: را)?(?: (?:وارد|بنویسید).*)?[^\\p{L}]*$'),
    'گذر ?واژه', 'پسورد', 'کلمه ?(?:ی ?)?عبور', 'کد ?(?:امنیتی|پویا|یک ?بار ?مصرف)', 'كلمة المرور|کلمة المرور', '密码|パスワード|비밀번호|סיסמה|पासवर्ड',
  ]],
  ['card', [
    words(
      'cvv2?', 'cvc2?', 'card (?:numbers?|no|details)', '(?:credit|debit|bank) cards?', 'card expir\\p{L}*',
      'kart (?:no|numara\\p{L}*|bilgi\\p{L}*)', '(?:kredi|banka) kart\\p{L}*',
      'kreditkarten?\\p{L}*', 'kartennummern?', 'números? de (?:la )?tarjetas?', 'tarjetas? de crédito', 'numéros? de (?:la )?cartes?', 'cartes? (?:bancaires?|de crédit)',
    ),
    'شماره ?(?:ی ?|ٔ ?|های ?)?کارت', '(?:اطلاعات|انقضای?) ?کارت', 'کارت ?(?:های ?)?(?:بانکی|اعتباری)', 'رقم البطاق', 'номера? карт', '卡号',
  ]],
  ['national_id', [
    words(
      'national (?:ids?|identity|codes?|insurance)', 'social security', 'ssn', 'passport (?:no|numbers?)', 'id cards?', 'identity (?:cards?|numbers?|no)',
      't\\.? ?c\\.? ?(?:kimlik|no)\\p{L}*', 'tckn', 'kimlik (?:no|numara\\p{L}*|kart\\p{L}*)',
    ),
    alone('id (?:numbers?|no)'),
    'کد ?(?:های ?)?ملی', '(?:شماره|سریال) ?(?:ی ?|ٔ ?)?(?:ملی|شناسنامه|گذرنامه|پاسپورت)', 'کارت ?ملی', 'رقم اله?وی', '身份证',
  ]],
] as const).map(([kind, patterns]) => [kind, new RegExp(patterns.join('|'), 'iu')]);

/** What a text asks for that a chat widget must not collect, or null. */
export function sensitiveKind(text: string): SensitiveKind | null {
  const plain = text.replace(/\u200c/g, ' ').replace(/İ/g, 'i').replace(/ي/g, 'ی').replace(/ك/g, 'ک').replace(/\s+/g, ' ');
  for (const [kind, pattern] of SENSITIVE) if (pattern.test(plain) || pattern.test(text)) return kind;
  return null;
}

// ─── The document ─────────────────────────────────────────────────────────

/** One key per problem: the panel has words for each (`widgetForms.problems.*`). */
export const FORM_PROBLEMS = [
  'invalid', 'too_large', 'too_many_fields', 'duplicate_id', 'label_required', 'too_long', 'sensitive_field',
  'options_required', 'too_many_options', 'type_not_allowed', 'marketing_required', 'duplicate_save_target', 'duplicate_field', 'url_invalid', 'no_fields',
] as const;
export type FormProblem = (typeof FORM_PROBLEMS)[number];

export type FormDocumentResult =
  | { ok: true; value: FormDocument }
  /** `field` is a field's id; `at` what of it (`label`, `options.2`…). */
  | { ok: false; problem: FormProblem; field?: string; at?: string };

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
/** Characters as a person counts them. */
const lengthOf = (text: string): number => [...text].length;
const oneLine = (v: unknown): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');
const lines = (v: unknown): string => (typeof v === 'string' ? v.replace(/\r\n?/g, '\n').replace(/[^\S\n]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim() : '');
const has = <T extends string>(list: readonly T[], v: unknown): v is T => (list as readonly unknown[]).includes(v);

function readField(raw: unknown, placement: FormPlacement): FormField | { problem: FormProblem; field?: string; at?: string } {
  if (!isRecord(raw) || typeof raw.id !== 'string' || !FORM_ITEM_ID.test(raw.id)) return { problem: 'invalid' };
  const fail = (problem: FormProblem, at?: string) => ({ problem, field: raw.id as string, ...(at ? { at } : {}) });
  if (!has(FORM_FIELD_TYPES, raw.type)) return fail('invalid', 'type');
  if (!has(FORM_FIELD_STATES, raw.state)) return fail('invalid', 'state');
  if (!fieldAllowedIn(raw.type, placement)) return fail('type_not_allowed', 'type');
  const type = raw.type;
  const field: FormField = { id: raw.id, type, label: oneLine(raw.label), state: raw.state };
  if (!field.label) return fail('label_required', 'label');
  if (lengthOf(field.label) > (type === 'agreement' ? FORM_LIMITS.agreement : FORM_LIMITS.label)) return fail('too_long', 'label');
  const help = oneLine(raw.help);
  if (lengthOf(help) > FORM_LIMITS.help) return fail('too_long', 'help');
  if (help) field.help = help;
  const placeholder = fieldHasPlaceholder(type) ? oneLine(raw.placeholder) : '';
  if (lengthOf(placeholder) > FORM_LIMITS.placeholder) return fail('too_long', 'placeholder');
  if (placeholder) field.placeholder = placeholder;
  // What is typed in, not what is picked ("Payment: credit card"), agreed to, or advised ("Never write your password here").
  if (type !== 'agreement' && !fieldHasOptions(type)) {
    if (sensitiveKind(field.label)) return fail('sensitive_field', 'label');
    if (placeholder && sensitiveKind(placeholder)) return fail('sensitive_field', 'placeholder');
  }
  if (fieldHasOptions(type)) {
    if (!Array.isArray(raw.options) || raw.options.length === 0) return fail('options_required', 'options');
    if (raw.options.length > FORM_LIMITS.options) return fail('too_many_options', 'options');
    const options: FormOption[] = [];
    for (const [i, o] of raw.options.entries()) {
      if (!isRecord(o) || typeof o.id !== 'string' || !FORM_ITEM_ID.test(o.id)) return fail('invalid', `options.${i}`);
      const label = oneLine(o.label);
      if (!label) return fail('label_required', `options.${i}`);
      if (lengthOf(label) > FORM_LIMITS.option) return fail('too_long', `options.${i}`);
      if (options.some((seen) => seen.id === o.id)) return fail('duplicate_id', `options.${i}`);
      options.push({ id: o.id, label });
    }
    field.options = options;
  }
  if (raw.saveTo != null && raw.saveTo !== '') {
    if (raw.saveTo !== fieldSaveTarget(type)) return fail('invalid', 'saveTo');
    field.saveTo = raw.saveTo as FormSaveTarget;
  }
  if (type === 'date') field.range = has(FORM_DATE_RANGES, raw.range) ? raw.range : 'any';
  if (type === 'agreement') {
    field.purpose = has(FORM_AGREEMENT_PURPOSES, raw.purpose) ? raw.purpose : 'terms';
    if (field.purpose === 'marketing' && field.state === 'required') return fail('marketing_required', 'state');
    if (raw.url != null && raw.url !== '') {
      const url = publicHttpsUrl(raw.url);
      if (!url) return fail('url_invalid', 'url');
      field.url = url;
    }
  }
  if (raw.editable === true && placement === 'chat' && type !== 'agreement' && type !== 'attachment' && !field.saveTo) field.editable = true;
  return field;
}

/** One of a kind: a second one could not be told apart by whoever answers, or by where it is saved. */
const SINGLE: readonly FormFieldType[] = ['department', 'contact_preference', 'attachment'];

/** A document as it may be saved, or its first problem. */
export function cleanFormDocument(input: unknown, placement: FormPlacement): FormDocumentResult {
  if (!isRecord(input) || !Array.isArray(input.fields)) return { ok: false, problem: 'invalid' };
  const title = oneLine(input.title);
  const intro = lines(input.intro);
  if (lengthOf(title) > FORM_LIMITS.title) return { ok: false, problem: 'too_long', at: 'title' };
  if (lengthOf(intro) > FORM_LIMITS.intro) return { ok: false, problem: 'too_long', at: 'intro' };
  if (input.fields.length > FORM_LIMITS.fields) return { ok: false, problem: 'too_many_fields' };
  const fields: FormField[] = [];
  for (const raw of input.fields) {
    const field = readField(raw, placement);
    if ('problem' in field) return { ok: false, ...field };
    if (fields.some((f) => f.id === field.id)) return { ok: false, problem: 'duplicate_id', field: field.id };
    if (SINGLE.includes(field.type) && fields.some((f) => f.type === field.type)) return { ok: false, problem: 'duplicate_field', field: field.id, at: 'type' };
    if (field.saveTo && fields.some((f) => f.saveTo === field.saveTo)) return { ok: false, problem: 'duplicate_save_target', field: field.id, at: 'saveTo' };
    fields.push(field);
  }
  // A form sent into a chat with nothing to fill in is a message.
  if (placement === 'chat' && !fields.some((f) => f.state !== 'hidden')) return { ok: false, problem: 'no_fields' };
  const value = { title, intro, fields };
  return JSON.stringify(value).length > FORM_LIMITS.bytes ? { ok: false, problem: 'too_large' } : { ok: true, value };
}

/** A stored document: a field that is not valid is left out, never the whole form. */
export function readFormDocument(stored: unknown, placement: FormPlacement): FormDocument {
  if (!isRecord(stored)) return { ...EMPTY_FORM_DOCUMENT, fields: [] };
  const fields: FormField[] = [];
  for (const raw of (Array.isArray(stored.fields) ? stored.fields : []).slice(0, FORM_LIMITS.fields)) {
    const field = readField(raw, placement);
    if (!('problem' in field) && !fields.some((f) => f.id === field.id)) fields.push(field);
  }
  return { title: cutText(oneLine(stored.title), FORM_LIMITS.title * 2), intro: cutText(lines(stored.intro), FORM_LIMITS.intro * 2), fields };
}

// ─── What a visitor gets ──────────────────────────────────────────────────

export interface PublicFormField {
  id: string;
  type: FormFieldType;
  label: string;
  required: boolean;
  help?: string;
  placeholder?: string;
  options?: FormOption[];
  range?: FormDateRange;
  purpose?: FormAgreementPurpose;
  url?: string;
  editable?: true;
  /** Contact details: never kept in this browser with the draft. */
  contact?: true;
}

export interface PublicForm { id: string; revision: number; title: string; intro: string; fields: PublicFormField[] }

export interface PublicFormContext {
  /** The workspace takes files now (its switch and its plan). */
  attachments: boolean;
  /** The departments a visitor may choose from, in the visitor's language. */
  departments: readonly FormOption[];
  /** The text in the visitor's language: `(itemId, field, original)`. */
  text?: (itemId: string, field: string, original: string) => string;
}

/** The registry's item of a field (P2D: kind `widget_form`); the form's own texts are the item `<formId>`. */
export const formFieldItemId = (formId: string, fieldId: string): string => `${formId}.${fieldId}`;
/** The registry's field of a field's label: a sentence agreed to never outlives its original. */
export const formLabelField = (type: FormFieldType): 'label' | 'agreement' => (type === 'agreement' ? 'agreement' : 'label');

/** Whether the field is asked now: hidden ones, files nobody takes and a choice of one department are not. */
export function isFieldAsked(field: FormField, context: Pick<PublicFormContext, 'attachments' | 'departments'>): boolean {
  if (field.state === 'hidden') return false;
  if (field.type === 'attachment') return context.attachments;
  return field.type !== 'department' || context.departments.length > 1;
}

export function publicForm(form: { id: string; revision: number; document: FormDocument }, context: PublicFormContext): PublicForm {
  const text = context.text ?? ((_item: string, _field: string, original: string) => original);
  const say = (item: string, field: string, original: string) => (original ? text(item, field, original) : original);
  return {
    id: form.id,
    revision: form.revision,
    title: say(form.id, 'title', form.document.title),
    intro: say(form.id, 'intro', form.document.intro),
    fields: form.document.fields.filter((f) => isFieldAsked(f, context)).map((f) => {
      const item = formFieldItemId(form.id, f.id);
      return {
        id: f.id,
        type: f.type,
        label: say(item, formLabelField(f.type), f.label),
        required: f.state === 'required',
        ...(f.help ? { help: say(item, 'help', f.help) } : {}),
        ...(f.placeholder ? { placeholder: say(item, 'placeholder', f.placeholder) } : {}),
        ...(f.options ? { options: f.options.map((o) => ({ id: o.id, label: say(item, `o.${o.id}`, o.label) })) } : {}),
        ...(f.type === 'department' ? { options: context.departments.map((d) => ({ id: d.id, label: d.label })) } : {}),
        ...(f.range && f.range !== 'any' ? { range: f.range } : {}),
        ...(f.purpose ? { purpose: f.purpose } : {}),
        ...(f.url ? { url: f.url } : {}),
        ...(f.editable ? { editable: true as const } : {}),
        ...(f.saveTo && f.saveTo !== 'department' || f.type === 'email' || f.type === 'phone' ? { contact: true as const } : {}),
      };
    }),
  };
}

// ─── What a visitor answers ───────────────────────────────────────────────

/** `value`: a text, an ISO date (`2026-12-26`), an option's id, a list of them, a boolean, a preference, an attachment's id. */
export type FormAnswerValue = string | string[] | boolean;

export interface FormAnswer {
  field: string;
  type: FormFieldType;
  /** As it was asked, in the visitor's language. */
  label: string;
  value: FormAnswerValue;
  /** The chosen options as they were shown; absent for the types whose value is already readable. */
  chosen?: string[];
  purpose?: FormAgreementPurpose;
  /** agreement: the language of the sentence that was read (`label`), and the page it linked. */
  language?: string;
  url?: string;
}

/** One key per error a field can have (`error` of a 400, with `field: '<id>'`), the same in the widget. */
export const FORM_ANSWER_ERRORS = ['field_required', 'field_invalid', 'field_too_long', 'date_past_only', 'date_future_only', 'contact_missing', 'file_missing'] as const;
export type FormAnswerError = (typeof FORM_ANSWER_ERRORS)[number];

export interface FormAnswerContext {
  /** Today where the visitor is said to be, `YYYY-MM-DD`; a day either side is taken for time zones. */
  today: string;
  /** An address or number the contact already has, or the form's own fields carry. */
  hasEmail: boolean;
  hasPhone: boolean;
}

export type FormAnswersResult = { ok: true; answers: FormAnswer[] } | { ok: false; error: FormAnswerError; field: string };

/** A phone or a day in ASCII, whatever keyboard typed its digits. */
export const formDigits = (v: string): string => asciiNumber(v);

/** The rule of the pre-chat form's e-mail (zod's `.email()`), for a value that is already trimmed. */
const EMAIL = /^(?!\.)(?!.*\.\.)([A-Z0-9_'+\-.]*)[A-Z0-9_+-]@([A-Z0-9][A-Z0-9-]*\.)+[A-Z]{2,}$/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A day that exists, 1900 to 2100, or null. */
export function isoDate(value: unknown): string | null {
  const text = typeof value === 'string' ? formDigits(value.trim()) : '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
  const at = new Date(`${text}T00:00:00Z`);
  if (Number.isNaN(at.getTime()) || at.toISOString().slice(0, 10) !== text) return null;
  return text >= '1900-01-01' && text <= '2100-12-31' ? text : null;
}
function shiftDay(iso: string, days: number): string {
  return new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

type One = { value: FormAnswerValue; chosen?: string[] } | { error: FormAnswerError } | null;

function readAnswer(field: PublicFormField, raw: unknown, context: FormAnswerContext): One {
  const text = (max: number, multi = false): One => {
    if (raw == null) return null;
    if (typeof raw !== 'string') return { error: 'field_invalid' };
    const value = multi ? raw.replace(/\r\n?/g, '\n').trim() : oneLine(raw);
    if (!value) return null;
    return lengthOf(value) > max ? { error: 'field_too_long' } : { value };
  };
  const picked = (ids: readonly unknown[]): One => {
    const options = field.options ?? [];
    const unique = [...new Set(ids)];
    const found = unique.map((id) => options.find((o) => o.id === id));
    return found.some((o) => !o) ? { error: 'field_invalid' } : { value: unique as string[], chosen: found.map((o) => o!.label) };
  };
  switch (field.type) {
    case 'short_text': return text(FORM_LIMITS.shortText);
    case 'long_text': return text(FORM_LIMITS.longText, true);
    case 'email': {
      const one = text(FORM_LIMITS.email);
      if (!one || 'error' in one) return one;
      return EMAIL.test(one.value as string) ? { value: (one.value as string).toLowerCase() } : { error: 'field_invalid' };
    }
    case 'phone': {
      const one = text(FORM_LIMITS.phone);
      if (!one || 'error' in one) return one;
      const digits = formDigits(one.value as string).replace(/[\s\-().]/g, '');
      return /^\+?\d{6,20}$/.test(digits) ? { value: digits } : { error: 'field_invalid' };
    }
    case 'date': {
      if (raw == null || raw === '') return null;
      const day = isoDate(raw);
      if (!day) return { error: 'field_invalid' };
      if (field.range === 'past' && day > shiftDay(context.today, 1)) return { error: 'date_past_only' };
      if (field.range === 'future' && day < shiftDay(context.today, -1)) return { error: 'date_future_only' };
      return { value: day };
    }
    case 'department': case 'radio': case 'dropdown': {
      if (raw == null || raw === '') return null;
      const one = picked([raw]);
      return one && 'value' in one ? { value: (one.value as string[])[0], chosen: one.chosen } : one;
    }
    case 'multi_select': {
      if (raw == null) return null;
      if (!Array.isArray(raw)) return { error: 'field_invalid' };
      return raw.length ? picked(raw) : null;
    }
    // An unticked box is an answer too, unless it had to be ticked.
    case 'checkbox': case 'agreement': {
      if (raw != null && typeof raw !== 'boolean') return { error: 'field_invalid' };
      return raw === true ? { value: true } : field.required ? null : { value: false };
    }
    case 'contact_preference': {
      if (raw == null || raw === '') return null;
      if (!has(CONTACT_PREFERENCES, raw)) return { error: 'field_invalid' };
      return { value: raw };
    }
    case 'attachment': {
      if (raw == null || raw === '') return null;
      return typeof raw === 'string' && UUID.test(raw) ? { value: raw.toLowerCase() } : { error: 'field_invalid' };
    }
  }
}

/**
 * The answers to a form as they are stored, or the first field with an error,
 * in the form's order. What the form does not ask is dropped, never refused:
 * an answer to a hidden field is nothing. Whether a file is the visitor's own
 * is the caller's to check (`file_missing`).
 */
export function readFormAnswers(form: Pick<PublicForm, 'fields'>, raw: unknown, context: FormAnswerContext): FormAnswersResult {
  const given = isRecord(raw) ? raw : {};
  const answers: FormAnswer[] = [];
  for (const field of form.fields) {
    const one = readAnswer(field, Object.prototype.hasOwnProperty.call(given, field.id) ? given[field.id] : null, context);
    if (one !== null && 'error' in one) return { ok: false, error: one.error, field: field.id };
    if (one === null || !('value' in one)) {
      if (field.required) return { ok: false, error: 'field_required', field: field.id };
      continue;
    }
    answers.push({
      field: field.id, type: field.type, label: field.label, value: one.value,
      ...(one.chosen ? { chosen: one.chosen } : {}),
      ...(field.purpose ? { purpose: field.purpose } : {}),
    });
  }
  const preference = answers.find((a) => a.type === 'contact_preference');
  if (preference && preference.value !== 'chat') {
    const known = preference.value === 'email' ? context.hasEmail : context.hasPhone;
    if (!known && !answers.some((a) => a.type === preference.value)) return { ok: false, error: 'contact_missing', field: preference.field };
  }
  return { ok: true, answers };
}

/** What the answers save besides themselves: the workspace's mapping, by target. */
export function formSaves(document: FormDocument, answers: readonly FormAnswer[]): Partial<Record<FormSaveTarget, string>> {
  const out: Partial<Record<FormSaveTarget, string>> = {};
  for (const answer of answers) {
    const target = document.fields.find((f) => f.id === answer.field)?.saveTo;
    if (target && typeof answer.value === 'string') out[target] = answer.value;
  }
  return out;
}

/** Stored answers, whatever the row holds. */
export function storedFormAnswers(stored: unknown): FormAnswer[] {
  return (Array.isArray(stored) ? stored : []).filter((a): a is FormAnswer => isRecord(a) && typeof a.field === 'string'
    && has(FORM_FIELD_TYPES, a.type) && typeof a.label === 'string'
    && (typeof a.value === 'string' || typeof a.value === 'boolean' || (Array.isArray(a.value) && a.value.every((v) => typeof v === 'string'))));
}

/** The words an answer needs that are not its own. */
export interface AnswerWords { yes: string; no: string; prefChat: string; prefEmail: string; prefPhone: string; fileAttached: string }

/** A day as people of the language write it: the Jalali calendar in Persian only. */
export function formDateText(iso: string, locale: string): string {
  const tag = locale === 'fa' ? 'fa-IR-u-ca-persian' : `${locale}-u-ca-gregory`;
  try {
    return new Intl.DateTimeFormat(tag, { timeZone: 'UTC', year: 'numeric', month: 'long', day: 'numeric' }).format(new Date(`${iso}T00:00:00Z`));
  } catch {
    return iso;
  }
}

/** One answer in words, for a chat bubble, a mail and the panel. */
export function formAnswerText(answer: FormAnswer, words: AnswerWords, locale: string): string {
  if (typeof answer.value === 'boolean') return answer.value ? words.yes : words.no;
  if (answer.chosen?.length) return answer.chosen.join(locale === 'fa' || locale === 'ar' || locale === 'ur' ? '، ' : ', ');
  if (answer.type === 'date') return formDateText(String(answer.value), locale);
  if (answer.type === 'contact_preference') return answer.value === 'email' ? words.prefEmail : answer.value === 'phone' ? words.prefPhone : words.prefChat;
  if (answer.type === 'attachment') return words.fileAttached;
  return Array.isArray(answer.value) ? answer.value.join(', ') : answer.value;
}

/** A question keeps its own mark: "What size? Large", not "What size?: Large". */
export const formAnswerLine = (label: string, answer: string): string => `${label}${/[?؟？!:：]\s*$/.test(label) ? '' : ':'} ${answer}`;

/** The answers as a message's body: every client that knows no form reads them there. */
export function formAnswersBody(title: string, answers: readonly FormAnswer[], words: AnswerWords, locale: string): string {
  return [title, ...answers.map((a) => formAnswerLine(a.label, formAnswerText(a, words, locale)))].filter(Boolean).join('\n');
}

// ─── In a thread ──────────────────────────────────────────────────────────

/**
 * `metadata` of the two messages. Everything in it reaches the visitor
 * (services/realtime/publish.ts keeps a list of what does not), so it names
 * the form and never an answer.
 */
export const FORM_REQUEST_KIND = 'form_request';
export const FORM_ANSWERS_KIND = 'form_answers';
export interface FormRequestMeta { kind: typeof FORM_REQUEST_KIND; v: 1; form_id: string }
export interface FormAnswersMeta { kind: typeof FORM_ANSWERS_KIND; v: 1; submission_id: string; edited?: true }
