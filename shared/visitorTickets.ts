/**
 * Tickets a website visitor opens in the chat widget
 * (docs/visitor-widget/P5.md): one conversation of the workspace's own Inbox
 * with a subject and a reference beside it. Never a ticket to the platform's
 * support, and never one of a WHMCS store.
 *
 *   setting    how the workspace offers them (TicketMode) and what the form
 *              asks (TicketFormSetting), two columns of widget_settings
 *   form       the same as a PublicForm (shared/widgetForms.ts), so that the
 *              forms' own module draws it and their own rule checks it
 *   state      what the visitor reads of it, from the conversation's status
 *              and who wrote last: the ticket has no status of its own
 *
 * The reference is for people to name a ticket by. It opens nothing: whose a
 * ticket is follows from whose the conversation is.
 *
 * Pure: no I/O.
 */
import { cutText } from './cutText.js';
import { WIDGET_TICKETS_KEY } from './visitorWidgetPlanKeys.js';
import {
  FORM_FIELD_STATES, FORM_LIMITS, readFormAnswers,
  type FormAnswerContext, type FormAnswerError, type FormFieldState, type FormOption, type PublicForm, type PublicFormField,
} from './widgetForms.js';
import type { TicketWordKey } from './widgetTicketWords.js';

/** The answer a panel save gives while migration 464 is not applied (409). */
export const TICKETS_MIGRATION_REQUIRED = { error: 'tickets_migration_required' } as const;

/**
 * off     as before: only the leave-a-message form while nobody is there
 * both    a ticket beside the chat and beside that form
 * prefer  a ticket in that form's place, which stays one press away
 */
export const TICKET_MODES = ['off', 'both', 'prefer'] as const;
export type TicketMode = (typeof TICKET_MODES)[number];

/** Where the visitor opened the form. */
export const TICKET_SOURCES = ['chat', 'home', 'list', 'offline', 'flow'] as const;
export type TicketSource = (typeof TICKET_SOURCES)[number];

export const TICKET_LIMITS = {
  /** Characters. */
  title: 80, intro: 300, done: 300,
  subject: FORM_LIMITS.shortText, description: FORM_LIMITS.longText,
  /** Of a subject made from the description. */
  madeSubject: 80,
  /** Tickets the visitor's list shows. */
  listed: 20,
} as const;

// ─── The workspace's setting ──────────────────────────────────────────────

/** What the owner decides about; the description is always asked, and always required. */
export const TICKET_FIELDS = ['subject', 'department', 'name', 'email', 'phone', 'attachment'] as const;
export type TicketField = (typeof TICKET_FIELDS)[number];

/** `title`, `intro` and `done` (said once it was sent) are the owner's own words; '' = the platform's. */
export interface TicketFormSetting { title: string; intro: string; done: string; fields: Record<TicketField, FormFieldState> }

export const DEFAULT_TICKET_FIELDS: Readonly<Record<TicketField, FormFieldState>> = Object.freeze({
  subject: 'required', department: 'optional', name: 'optional', email: 'required', phone: 'hidden', attachment: 'optional',
});

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const has = <T extends string>(list: readonly T[], v: unknown): v is T => (list as readonly unknown[]).includes(v);
const lengthOf = (text: string): number => [...text].length;
const oneLine = (v: unknown): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');
const lines = (v: unknown): string => (typeof v === 'string' ? v.replace(/\r\n?/g, '\n').replace(/[^\S\n]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim() : '');

export const TICKET_FORM_PROBLEMS = ['invalid', 'too_long'] as const;
export type TicketFormProblem = (typeof TICKET_FORM_PROBLEMS)[number];
export type TicketFormResult = { ok: true; value: TicketFormSetting } | { ok: false; problem: TicketFormProblem; at: string };

const OWN_TEXTS = ['title', 'intro', 'done'] as const;
const textOf = (key: (typeof OWN_TEXTS)[number], value: unknown): string => (key === 'title' ? oneLine(value) : lines(value));

/** The setting as it may be saved, or its first problem (`at`: `title`, `fields.email`…). `{}` is the default. */
export function cleanTicketForm(input: unknown): TicketFormResult {
  if (!isRecord(input)) return { ok: false, problem: 'invalid', at: '' };
  for (const key of Object.keys(input)) if (key !== 'fields' && !has(OWN_TEXTS, key)) return { ok: false, problem: 'invalid', at: key };
  const own = { title: '', intro: '', done: '' };
  for (const key of OWN_TEXTS) {
    const raw = input[key];
    if (raw != null && typeof raw !== 'string') return { ok: false, problem: 'invalid', at: key };
    // Too long before it is walked, or after it was tidied.
    if (typeof raw === 'string' && raw.length > TICKET_LIMITS[key] * 4) return { ok: false, problem: 'too_long', at: key };
    own[key] = textOf(key, raw);
    if (lengthOf(own[key]) > TICKET_LIMITS[key]) return { ok: false, problem: 'too_long', at: key };
  }
  if (input.fields != null && !isRecord(input.fields)) return { ok: false, problem: 'invalid', at: 'fields' };
  const fields = { ...DEFAULT_TICKET_FIELDS };
  for (const [key, state] of Object.entries(input.fields ?? {})) {
    if (!has(TICKET_FIELDS, key) || !has(FORM_FIELD_STATES, state)) return { ok: false, problem: 'invalid', at: `fields.${key}` };
    fields[key] = state;
  }
  return { ok: true, value: { ...own, fields } };
}

/** What the row holds, whatever that is: what is not valid is the default. */
export function readTicketForm(stored: unknown): TicketFormSetting {
  const raw = isRecord(stored) ? stored : {};
  const given = isRecord(raw.fields) ? raw.fields : {};
  const own = (key: (typeof OWN_TEXTS)[number]): string => cutText(textOf(key, raw[key]), TICKET_LIMITS[key] * 2);
  return {
    title: own('title'), intro: own('intro'), done: own('done'),
    fields: Object.fromEntries(TICKET_FIELDS.map((key) => [key, has(FORM_FIELD_STATES, given[key]) ? given[key] : DEFAULT_TICKET_FIELDS[key]])) as Record<TicketField, FormFieldState>,
  };
}

/** How tickets are offered to visitors now: 'off' without the plan, with the chat off, and before migration 464. */
export function ticketMode(
  features: Readonly<Record<string, boolean>> | null | undefined, settings: Readonly<Record<string, unknown>> | null | undefined,
): TicketMode {
  const mode = settings?.ticket_mode;
  return features?.[WIDGET_TICKETS_KEY] === true && settings?.chat_enabled !== false && has(TICKET_MODES, mode) ? mode : 'off';
}

// ─── The form ─────────────────────────────────────────────────────────────

/** The form's own id, for its draft in the browser, and its fields' (FORM_ITEM_ID). */
export const TICKET_FORM_ID = 'ticket';
export const TICKET_FIELD_IDS = {
  subject: 'subject', department: 'department', description: 'description',
  name: 'contactname', email: 'contactemail', phone: 'contactphone', attachment: 'attachment',
} as const;
type TicketFormField = keyof typeof TICKET_FIELD_IDS;

/** What the workspace knows of this visitor already: it is not asked again. */
export interface TicketKnown { name: boolean; email: boolean; phone: boolean }

export interface TicketFormContext {
  words: Readonly<Record<TicketWordKey, string>>;
  /** The workspace takes files now (its switch and its plan). */
  attachments: boolean;
  /** The departments a visitor may choose from, in the visitor's language. */
  departments: readonly FormOption[];
  known: TicketKnown;
  /** The owner's own text in the visitor's language. */
  text?: (field: 'title' | 'intro' | 'done', original: string) => string;
}

const TYPES: Record<TicketFormField, { type: PublicFormField['type']; word: TicketWordKey; contact?: true }> = {
  subject: { type: 'short_text', word: 'subject' },
  department: { type: 'department', word: 'department' },
  description: { type: 'long_text', word: 'description' },
  name: { type: 'short_text', word: 'name', contact: true },
  email: { type: 'email', word: 'email', contact: true },
  phone: { type: 'phone', word: 'phone', contact: true },
  attachment: { type: 'attachment', word: 'attachment' },
};

/** Whether two askings are the same one: which fields, required or not, and the departments; no words. */
function revisionOf(fields: readonly PublicFormField[]): number {
  let hash = 0x811c9dc5;
  for (const ch of fields.map((f) => `${f.id}${f.required ? '!' : '?'}${(f.options ?? []).map((o) => o.id).join(',')}`).join(';')) {
    hash = Math.imul(hash ^ ch.charCodeAt(0), 0x01000193) >>> 0;
  }
  return hash;
}

/** The form as this visitor is asked it now. */
export function ticketForm(setting: TicketFormSetting, context: TicketFormContext): PublicForm {
  const { words, known } = context;
  const own = (field: 'title' | 'intro', fallback: string) => (setting[field] ? context.text?.(field, setting[field]) ?? setting[field] : fallback);
  const stateOf = (key: TicketFormField): FormFieldState => {
    if (key === 'description') return 'required';
    if ((key === 'name' || key === 'email' || key === 'phone') && known[key]) return 'hidden';
    if (key === 'attachment' && !context.attachments) return 'hidden';
    return key === 'department' && context.departments.length < 2 ? 'hidden' : setting.fields[key];
  };
  const fields = (Object.keys(TICKET_FIELD_IDS) as TicketFormField[]).flatMap((key): PublicFormField[] => {
    const state = stateOf(key);
    const { type, word, contact } = TYPES[key];
    return state === 'hidden' ? [] : [{
      id: TICKET_FIELD_IDS[key], type, label: words[word], required: state === 'required',
      ...(key === 'department' ? { options: context.departments.map((d) => ({ id: d.id, label: d.label })) } : {}),
      ...(contact ? { contact } : {}),
    }];
  });
  return { id: TICKET_FORM_ID, revision: revisionOf(fields), title: own('title', words.create), intro: own('intro', ''), fields };
}

export interface TicketAnswers {
  subject: string;
  description: string;
  departmentId: string | null;
  name: string | null;
  email: string | null;
  phone: string | null;
  attachmentId: string | null;
}
export type TicketAnswersResult = { ok: true; value: TicketAnswers } | { ok: false; error: FormAnswerError; field: string };

/** The answers, or the first field with an error. Whether a file is the visitor's own is the caller's to check. */
export function readTicketAnswers(form: Pick<PublicForm, 'fields'>, raw: unknown, context: FormAnswerContext): TicketAnswersResult {
  const read = readFormAnswers(form, raw, context);
  if (read.ok === false) return read;
  const said = (key: TicketFormField): string | null => {
    const value = read.answers.find((a) => a.field === TICKET_FIELD_IDS[key])?.value;
    return typeof value === 'string' ? value : null;
  };
  const description = said('description');
  if (!description) return { ok: false, error: 'field_required', field: TICKET_FIELD_IDS.description };
  return {
    ok: true,
    value: {
      subject: said('subject') ?? madeSubject(description), description, departmentId: said('department'),
      name: said('name'), email: said('email'), phone: said('phone'), attachmentId: said('attachment'),
    },
  };
}

/** The subject of a ticket that was given none: its first line. */
function madeSubject(description: string): string {
  const first = oneLine(description.split('\n').find((line) => line.trim()) ?? '');
  const cut = cutText(first, TICKET_LIMITS.madeSubject - 1);
  return cut === first ? first : `${cut}…`;
}

/** The ticket's first message, as every client reads it: the subject, then what was written. */
export const ticketBody = (ticket: Pick<TicketAnswers, 'subject' | 'description'>): string =>
  (ticket.description === ticket.subject ? ticket.subject : `${ticket.subject}\n\n${ticket.description}`);

// ─── The reference ────────────────────────────────────────────────────────

/** No letter or digit that is taken for another one. */
const LETTERS = '23456789ABCDEFGHJKMNPQRSTVWXYZ';
export const TICKET_REFERENCE = /^[2-9A-HJKMNP-TV-Z]{4}(?:-[2-9A-HJKMNP-TV-Z]{4}){2}$/;
/** `bytes`: 12 random ones or more. 58 bits: nobody counts up to another one, and it opens nothing. */
export function ticketReference(bytes: Uint8Array): string {
  if (bytes.length < 12) throw new Error('a ticket reference needs 12 random bytes');
  const chars = Array.from(bytes.slice(0, 12), (b) => LETTERS[b % LETTERS.length]);
  return [0, 4, 8].map((at) => chars.slice(at, at + 4).join('')).join('-');
}

// ─── What the visitor and the team read of it ─────────────────────────────

export const TICKET_STATES = ['waiting_for_team', 'waiting_for_you', 'resolved', 'closed'] as const;
export type TicketState = (typeof TICKET_STATES)[number];

/** `lastTurn`: who wrote last, the visitor or the team (the AI included). `pending` is the team saying that it waits for the visitor. */
export function ticketState(status: unknown, lastTurn: 'visitor' | 'team' | null): TicketState {
  if (status === 'closed') return 'closed';
  if (status === 'resolved') return 'resolved';
  return status === 'pending' || lastTurn === 'team' ? 'waiting_for_you' : 'waiting_for_team';
}

/** A ticket as its visitor gets it. */
export interface VisitorTicket {
  reference: string;
  subject: string;
  state: TicketState;
  conversation_id: string;
  created_at: string;
  updated_at: string;
  /** Answers of the team they have not seen. */
  unread: number;
}

/** GET /api/widget/tickets. `form`: null while a new one cannot be opened now (`closed`: why). */
export interface VisitorTicketsAnswer {
  tickets: VisitorTicket[];
  form: PublicForm | null;
  /** hidden: the workspace takes no message while it is away. busy: one of theirs is not closed yet. */
  closed: 'hidden' | 'busy' | null;
}

/** `ticket` of a conversation in the Inbox's list and by id; absent without one. */
export interface ConversationTicket {
  reference: string;
  subject: string;
  source: TicketSource;
  created_at: string;
  /** The closed ticket it goes on from. */
  follow_up_of: { reference: string; conversation_id: string } | null;
}

/** `config.tickets`; absent while tickets are off. */
export interface PublicTicketsConfig {
  mode: Exclude<TicketMode, 'off'>;
  words: Record<TicketWordKey, string>;
  /** The forms' own words and stylesheet: the form is drawn by their module, with or without `config.forms`. */
  formWords: Record<string, string>;
  styleUrl: string | null;
  formStyleUrl: string | null;
}
