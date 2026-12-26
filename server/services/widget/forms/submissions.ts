/**
 * What visitors answered (`widget_form_submissions`, migration 450): checking
 * an answer against the form as it is now, keeping it once, and the details it
 * is saved to (docs/visitor-widget/P3A.md §4). Nothing here logs an answer.
 */
import crypto from 'node:crypto';
import type { Request } from 'express';
import { z } from 'zod';
import type { ServerConfig } from '../../../config.js';
import type { ServiceClient } from '../../../supabase.js';
import { visitorFileSendable } from '../../../routes/widgetAttachments.js';
import {
  FORM_LIMITS, formSaves, readFormAnswers, storedFormAnswers, type FormAnswer, type FormPlacement, type FormSaveTarget, type PublicForm,
} from '../../../../shared/widgetForms.js';
import { unverifiedKey } from '../claimedIdentity.js';
import { findVisitorContact } from '../visitorContact.js';
import { getWorkspaceWidgetSnapshot } from '../configSnapshot.js';
import { formAsk, FORMS_UNREADABLE, formsPlan, readWidgetForm, type FormAsk } from './ask.js';
import { planHasForms } from './publicForms.js';
import { isFormsTableMissing, type WidgetForm } from './store.js';

export const SUBMISSION_COLUMNS = 'id, form_id, placement, form_name, form_revision, client_submission_id, visitor_id, contact_id, conversation_id, message_id, answers, request_hash, language, revision, created_at, updated_at';

export interface SubmissionRow {
  id: string;
  form_id: string | null;
  placement: FormPlacement;
  form_name: string;
  form_revision: number;
  client_submission_id: string;
  visitor_id: string;
  contact_id: string | null;
  conversation_id: string | null;
  message_id: string | null;
  answers: FormAnswer[];
  /** What was sent, to tell a retry from other answers under the same id. */
  request_hash: string;
  language: string;
  revision: number;
  created_at: string;
  updated_at: string;
}

export const submissionOf = (row: unknown): SubmissionRow => ({ ...(row as SubmissionRow), answers: storedFormAnswers((row as SubmissionRow).answers) });

/** The body of an answer, as the widget sends it. */
export const submitSchema = z.object({
  client_submission_id: z.string().uuid(),
  revision: z.number().int().min(1).max(2_147_483_647),
  locale: z.string().max(35),
  answers: z.record(z.unknown()),
  /** The fields the visitor was shown: a department, or the files, may have come or gone without a new revision. */
  asked: z.array(z.string().max(20)).max(FORM_LIMITS.fields).optional(),
  /** Each agreement's sentence as it stood on the screen: another translation of it may have been published since, without a new revision. */
  sentences: z.record(z.string().max(FORM_LIMITS.agreement)).optional(),
});
export type SubmitBody = z.infer<typeof submitSchema>;
/** `form` of POST /identity/prechat and /offline-messages. */
export const embeddedFormSchema = submitSchema.extend({ id: z.string().uuid() });
export type EmbeddedForm = z.infer<typeof embeddedFormSchema>;

export interface FormVisitor {
  config: ServerConfig;
  sb: ServiceClient;
  req: Request;
  workspaceId: string;
  /** The SIGNED visitor id, or null for a page that keeps no cookie. */
  visitorId: string | null;
}

/** What this visitor sent under this id before, or null. Throws when it cannot be read. */
export async function readSubmission(
  sb: ServiceClient, workspaceId: string, visitorId: string, by: { clientId: string } | { id: string },
): Promise<SubmissionRow | null> {
  const query = sb.from('widget_form_submissions').select(SUBMISSION_COLUMNS).eq('workspace_id', workspaceId).eq('visitor_id', visitorId);
  const { data, error } = await ('id' in by ? query.eq('id', by.id) : query.eq('client_submission_id', by.clientId)).maybeSingle();
  if (error) {
    if (isFormsTableMissing(error)) return null;
    throw new Error(`reading a form submission: ${error.message}`);
  }
  return data ? submissionOf(data) : null;
}

/** What the form's own fields said beside the workspace's. */
export interface TypedBeside { email?: string | null; phone?: string | null; name?: string | null; message?: string | null; department?: string | null }

/** Keys in one order: the same words are the same text. */
const canonical = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(canonical);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, canonical(v)]));
};
export const contentHash = (value: unknown): string => crypto.createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');

/** A submission's content. Not the revision or the language: a retry may come from a page that learnt a newer one. */
export const submissionHash = (formId: string, answers: Record<string, unknown>, typed: TypedBeside = {}): string => contentHash([
  formId, answers, ...[typed.email, typed.phone, typed.name, typed.message, typed.department].map((v) => v || null),
]);

/**
 * Other answers under the id of ones that are kept: the visitor corrected
 * something after an answer of ours was lost. Never "sent": the widget sends
 * them again under an id of their own.
 */
export const SUBMISSION_CHANGED: { refused: Refusal } = { refused: { status: 409, body: { error: 'submission_changed' } } };

/** Whether the visitor can be reached by e-mail and by phone: what they typed now, or their contact has (a claim counts). */
export async function knownWays(
  visitor: FormVisitor, typed: { email?: string | null; phone?: string | null } = {},
): Promise<{ hasEmail: boolean; hasPhone: boolean }> {
  const own = visitor.visitorId
    ? await findVisitorContact<{ id: string; email: string | null; phone: string | null; metadata: Record<string, unknown> | null }>(
      visitor.sb, visitor.workspaceId, visitor.visitorId, 'id, email, phone, metadata')
    : null;
  const has = (column: 'email' | 'phone') => !!(typed[column]?.trim() || own?.[column] || own?.metadata?.[unverifiedKey(column)]);
  return { hasEmail: has('email'), hasPhone: has('phone') };
}

export interface Refusal { status: number; body: Record<string, unknown> }

/** What is kept as agreed to is what was read: every agreement of the form as it is now was shown in these words. */
const sameSentences = (sentences: Readonly<Record<string, string>> | undefined, shown: PublicForm): boolean =>
  shown.fields.every((f) => f.type !== 'agreement' || sentences?.[f.id] === f.label);

const sameFields = (asked: readonly string[], shown: PublicForm): boolean =>
  asked.length === shown.fields.length && shown.fields.every((f) => asked.includes(f.id));

/** A department that is not offered any more is no slip of the visitor's: they are shown the ones there are. */
export function departmentGone(shown: Pick<PublicForm, 'fields'>, answers: Record<string, unknown>, failed: { error: string; field: string }): boolean {
  return failed.error === 'field_invalid' && typeof answers[failed.field] === 'string'
    && shown.fields.some((f) => f.id === failed.field && f.type === 'department');
}

/**
 * What was agreed to stays with the answer: the sentence is its label; the
 * page it linked and the language it was read in are added. A sentence nobody
 * translated is in the workspace's own language.
 */
export function withAgreements(answers: readonly FormAnswer[], form: Pick<WidgetForm, 'document'>, language: { id: string; own: string | null }): FormAnswer[] {
  return answers.map((answer) => {
    const field = answer.type === 'agreement' ? form.document.fields.find((f) => f.id === answer.field) : undefined;
    if (!field) return answer;
    return {
      ...answer,
      language: (field.label === answer.label && language.own) || language.id,
      ...(field.url ? { url: field.url } : {}),
    };
  });
}

/** The answers held to the form as it is now, the file included. Writes nothing. */
export async function checkAnswers(
  visitor: FormVisitor, ask: FormAsk, form: WidgetForm, submit: SubmitBody, typed: { email?: string | null; phone?: string | null } = {},
): Promise<{ answers: FormAnswer[] } | { refused: Refusal }> {
  const shown = await ask.show(form);
  const changed = { refused: { status: 409, body: { error: 'form_changed', form: shown } } };
  // The same revision may ask something else now: files taken or not, a second department.
  if (submit.revision !== form.revision || submit.asked && !sameFields(submit.asked, shown) || !sameSentences(submit.sentences, shown)) return changed;
  const read = readFormAnswers(shown, submit.answers, { today: new Date().toISOString().slice(0, 10), ...(await knownWays(visitor, typed)) });
  const refuse = (error: string, field: string) => ({ refused: { status: 400, body: { error, field, form: true } } });
  if (read.ok === false) return departmentGone(shown, submit.answers, read) ? changed : refuse(read.error, read.field);
  const file = read.answers.find((a) => a.type === 'attachment');
  // Another visitor's file, one that is on a message already and one that is
  // gone answer alike.
  if (file && !(await visitorFileSendable(visitor.config, {
    attachmentId: String(file.value), workspaceId: visitor.workspaceId, visitorId: visitor.visitorId, clientMessageId: null,
  }))) return refuse('file_missing', file.field);
  return { answers: withAgreements(read.answers, form, ask.language) };
}

/** An answer to a form that is part of another one (`prechat`, `offline`), ready to be written. */
export interface PreparedForm {
  ask: FormAsk;
  /** Null once it was deleted: only an answer kept before is finished then. */
  form: WidgetForm | null;
  submit: SubmitBody;
  hash: string;
  /** Kept by an earlier request with the same id: finished, never written again. */
  existing: SubmissionRow | null;
  answers: FormAnswer[];
}

/**
 * The extra fields that came with a pre-chat or leave-a-message form. Neither:
 * there is nothing to keep (none sent, or the form was switched off, deleted
 * or dropped from the plan since), and the rest of the request goes on.
 */
export async function prepareEmbeddedForm(
  visitor: FormVisitor, placement: 'prechat' | 'offline', submit: EmbeddedForm | null | undefined, typed: TypedBeside,
): Promise<{ prepared: PreparedForm | null; refused: Refusal | null }> {
  const nothing = { prepared: null, refused: null };
  if (!submit) return nothing;
  const [existing, form] = await Promise.all([
    visitor.visitorId ? readSubmission(visitor.sb, visitor.workspaceId, visitor.visitorId, { clientId: submit.client_submission_id }) : null,
    readWidgetForm(visitor.sb, visitor.workspaceId, submit.id),
  ]);
  const hash = submissionHash(submit.id, submit.answers, typed);
  if (existing && existing.request_hash !== hash) return { prepared: null, ...SUBMISSION_CHANGED };
  const usable = !!form && form.enabled && form.placement === placement;
  if (!existing && !usable) return nothing;
  const ask = await formAsk(visitor.config, visitor.req, visitor.workspaceId, submit.locale);
  if (existing) return { prepared: { ask, form, submit, hash, existing, answers: existing.answers }, refused: null };
  const plan = formsPlan(ask.snap);
  if (plan !== 'on') return plan === 'off' ? nothing : { prepared: null, refused: FORMS_UNREADABLE };
  const checked = await checkAnswers(visitor, ask, form!, submit, typed);
  return 'refused' in checked ? { prepared: null, refused: checked.refused } : { prepared: { ask, form, submit, hash, existing: null, answers: checked.answers }, refused: null };
}

/** Keeps the answers, once: the same id again gives the row that is there, or a refusal when it says something else. */
export async function keepSubmission(
  visitor: FormVisitor & { visitorId: string }, prepared: PreparedForm, link: { contactId?: string | null; conversationId?: string | null } = {},
): Promise<SubmissionRow | { refused: Refusal }> {
  if (prepared.existing) return prepared.existing;
  const form = prepared.form!;
  const { data, error } = await visitor.sb.from('widget_form_submissions').insert({
    workspace_id: visitor.workspaceId, form_id: form.id, placement: form.placement, form_name: form.name, form_revision: form.revision,
    client_submission_id: prepared.submit.client_submission_id, visitor_id: visitor.visitorId,
    contact_id: link.contactId ?? null, conversation_id: link.conversationId ?? null,
    answers: prepared.answers, request_hash: prepared.hash, language: prepared.ask.language.id,
  }).select(SUBMISSION_COLUMNS).single();
  if (data) return submissionOf(data);
  // The same answer sent twice at once: the other request kept it.
  const raced = error?.code === '23505'
    ? await readSubmission(visitor.sb, visitor.workspaceId, visitor.visitorId, { clientId: prepared.submit.client_submission_id }) : null;
  if (!raced) throw new Error(`keeping a form submission: ${error?.message ?? 'no row'}`);
  return raced.request_hash === prepared.hash ? raced : SUBMISSION_CHANGED;
}

/** Fills in what a submission learnt later (its contact, conversation, message). Throws when it could not. */
export async function linkSubmission(
  sb: ServiceClient, row: SubmissionRow, link: Partial<Pick<SubmissionRow, 'contact_id' | 'conversation_id' | 'message_id'>>,
): Promise<SubmissionRow> {
  const missing = Object.fromEntries(Object.entries(link).filter(([key, value]) => value && !row[key as keyof SubmissionRow]));
  if (!Object.keys(missing).length) return row;
  const { error } = await sb.from('widget_form_submissions').update(missing).eq('id', row.id);
  if (error) throw new Error(`linking a form submission: ${error.message}`);
  return { ...row, ...missing };
}

/** Where the workspace saves the answers besides the submission. */
export const savesOf = (prepared: Pick<PreparedForm, 'form' | 'answers'>): Partial<Record<FormSaveTarget, string>> =>
  (prepared.form ? formSaves(prepared.form.document, prepared.answers) : {});

const LINK_WITHIN_MS = 24 * 60 * 60 * 1000;

/**
 * The pre-chat answers the visitor gave before they had a conversation belong
 * to the one their message starts. Gives back the department they chose there.
 * Never throws: the message is what matters.
 */
export async function linkPrechatAnswers(
  config: ServerConfig, sb: ServiceClient, input: { workspaceId: string; visitorId: string; conversationId: string },
): Promise<string | null> {
  try {
    // Without the plan no form was asked: a conversation costs no read more.
    if (!planHasForms((await getWorkspaceWidgetSnapshot(config, input.workspaceId)).entitlements)) return null;
    const { data, error } = await sb.from('widget_form_submissions')
      .update({ conversation_id: input.conversationId })
      .eq('workspace_id', input.workspaceId).eq('visitor_id', input.visitorId).eq('placement', 'prechat').is('conversation_id', null)
      .gte('created_at', new Date(Date.now() - LINK_WITHIN_MS).toISOString())
      .select(SUBMISSION_COLUMNS);
    if (error) {
      if (!isFormsTableMissing(error)) console.warn('[widget-forms] pre-chat answers not linked:', error.message);
      return null;
    }
    const rows = (data ?? []).map(submissionOf).sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
    const [newest] = rows;
    if (!newest?.form_id || !newest.answers.some((a) => a.type === 'department')) return null;
    const form = await readWidgetForm(sb, input.workspaceId, newest.form_id);
    return form ? formSaves(form.document, newest.answers).department ?? null : null;
  } catch (err) {
    console.warn('[widget-forms] pre-chat answers not linked:', err instanceof Error ? err.message : err);
    return null;
  }
}
