/**
 * Answers to a form that stands in a conversation (docs/visitor-widget/P3A.md
 * §4.3 and §4.5): the submission is kept first, then the visitor's message
 * that says it in words, once each however often it is sent. A failure between
 * the two is repaired by the retry, which writes only what is missing.
 */
import type { ServerConfig } from '../../../config.js';
import type { ServiceClient } from '../../../supabase.js';
import { attachUploadedFileToMessage } from '../../../routes/widgetAttachments.js';
import {
  FORM_ANSWERS_KIND, FORM_LIMITS, FORM_REQUEST_KIND, formAnswerLine, formAnswersBody, readFormAnswers, type FormAnswer, type PublicForm,
} from '../../../../shared/widgetForms.js';
import { getClientCountry, getClientIp } from '../../../utils/clientIp.js';
import { patchConversationMetadata } from '../../conversationMetadata.js';
import { CHAT_NOT_ENABLED, widgetChatOpen } from '../chatGate.js';
import { visitorTextLocale } from '../configSnapshot.js';
import { storeMessageIdentity } from '../messageIdentity.js';
import { verifyConversationOwnership } from '../security.js';
import { deliverVisitorMessage, type StoredVisitorMessage } from '../visitorMessage.js';
import { formAsk, FORMS_UNREADABLE, formsPlan, readWidgetForm, type FormAsk } from './ask.js';
import type { WidgetForm } from './store.js';
import {
  checkAnswers, contentHash, departmentGone, keepSubmission, knownWays, linkSubmission, readSubmission, savesOf,
  SUBMISSION_CHANGED, SUBMISSION_COLUMNS, submissionHash, submissionOf,
  type FormVisitor, type PreparedForm, type Refusal, type SubmissionRow, type SubmitBody,
} from './submissions.js';

type Visitor = FormVisitor & { visitorId: string };
export interface VisitorSubmission { id: string; revision: number; answers: FormAnswer[]; editable: boolean }
export type ThreadAnswer = { submission: VisitorSubmission; message_id: string | null } | { refused: Refusal };

const NOT_FOUND: { refused: Refusal } = { refused: { status: 404, body: { error: 'form_not_found' } } };
const refuse = (status: number, body: Record<string, unknown>): { refused: Refusal } => ({ refused: { status, body } });
/** Null while the plan has the forms; without them `none`. */
const withoutForms = (ask: FormAsk, none: { refused: Refusal }): { refused: Refusal } | null => {
  const plan = formsPlan(ask.snap);
  return plan === 'on' ? null : plan === 'off' ? none : { refused: FORMS_UNREADABLE };
};
/** Null while the chat takes messages: these forms are answered with one. */
const closedChat = async (visitor: Visitor): Promise<{ refused: Refusal } | null> =>
  ((await widgetChatOpen(visitor.config, visitor.sb, visitor.workspaceId)) ? null : refuse(403, CHAT_NOT_ENABLED));
const MESSAGE_COLUMNS = 'id, conversation_id, sender_type, body, created_at, metadata, seen_at';

/** The visitor's own conversation, or null. Throws when it cannot be told. */
async function ownConversation(visitor: Visitor, conversationId: string) {
  const owned = await verifyConversationOwnership(visitor.config, conversationId, visitor.workspaceId, null, null, visitor.req);
  if (owned.failed) throw new Error('conversation_read_failed');
  return owned.valid ? owned.conversation : null;
}

const mayChange = (row: SubmissionRow, form: WidgetForm | null, conversationStatus: string | null | undefined): boolean =>
  !!form && form.enabled && row.placement === 'chat' && conversationStatus !== 'closed'
  && Date.parse(row.created_at) > Date.now() - FORM_LIMITS.editHours * 3_600_000
  && form.document.fields.some((f) => f.editable && f.state !== 'hidden');

async function forVisitor(visitor: Visitor, row: SubmissionRow, form?: WidgetForm | null): Promise<VisitorSubmission> {
  const [own, conversation] = await Promise.all([
    form === undefined ? (row.form_id ? readWidgetForm(visitor.sb, visitor.workspaceId, row.form_id) : null) : form,
    row.conversation_id ? ownConversation(visitor, row.conversation_id) : null,
  ]);
  return { id: row.id, revision: row.revision, answers: row.answers, editable: !!conversation && mayChange(row, own, conversation.status) };
}

/** The newest message in which the team asked for this form there, or null. */
async function requestedAt(sb: ServiceClient, conversationId: string, formId: string): Promise<string | null> {
  const { data, error } = await sb.from('conversation_messages').select('id, created_at')
    .eq('conversation_id', conversationId).neq('sender_type', 'contact')
    .filter('metadata->>kind', 'eq', FORM_REQUEST_KIND).filter('metadata->>form_id', 'eq', formId)
    .order('created_at', { ascending: false }).limit(1).maybeSingle();
  if (error) throw new Error(`reading a form request: ${error.message}`);
  return (data?.created_at as string | undefined) ?? null;
}

/** The form that may be answered in that conversation, or null. */
async function requestedForm(visitor: Visitor, formId: string, conversationId: string): Promise<{ form: WidgetForm; at: string } | null> {
  const at = await requestedAt(visitor.sb, conversationId, formId);
  const form = at ? await readWidgetForm(visitor.sb, visitor.workspaceId, formId) : null;
  return at && form?.enabled && form.placement === 'chat' ? { form, at } : null;
}

/** GET /api/widget/forms/:id: the form as it is asked, and what the visitor answered since it was last sent. */
export async function readThreadForm(
  visitor: Visitor, formId: string, conversationId: string, locale: unknown,
): Promise<{ form: PublicForm; submission: VisitorSubmission | null } | { refused: Refusal }> {
  const off = await closedChat(visitor);
  if (off) return off;
  if (!(await ownConversation(visitor, conversationId))) return NOT_FOUND;
  const asked = await requestedForm(visitor, formId, conversationId);
  if (!asked) return NOT_FOUND;
  const ask = await formAsk(visitor.config, visitor.req, visitor.workspaceId, locale);
  const withheld = withoutForms(ask, NOT_FOUND);
  if (withheld) return withheld;
  const { data, error } = await visitor.sb.from('widget_form_submissions').select(SUBMISSION_COLUMNS)
    .eq('workspace_id', visitor.workspaceId).eq('conversation_id', conversationId).eq('visitor_id', visitor.visitorId).eq('form_id', formId)
    .gte('created_at', asked.at).order('created_at', { ascending: false }).limit(1).maybeSingle();
  if (error) throw new Error(`reading a form submission: ${error.message}`);
  return { form: await ask.show(asked.form), submission: data ? await forVisitor(visitor, submissionOf(data), asked.form) : null };
}

interface AnswerMessage {
  row: SubmissionRow;
  clientMessageId: string;
  body: string;
  fileId?: string | null;
  metadata?: Record<string, unknown>;
}

const messageByClientId = async (sb: ServiceClient, conversationId: string, clientMessageId: string): Promise<StoredVisitorMessage | null> => {
  const { data, error } = await sb.from('conversation_messages').select(MESSAGE_COLUMNS)
    .eq('conversation_id', conversationId).filter('metadata->>client_message_id', 'eq', clientMessageId).maybeSingle();
  if (error) throw new Error(`reading a message: ${error.message}`);
  return (data as StoredVisitorMessage | null) ?? null;
};

/** The visitor's message, once. `fresh`: this request wrote it. */
async function storeAnswerMessage(visitor: Visitor, ask: FormAsk, message: AnswerMessage): Promise<{ row: StoredVisitorMessage; fresh: boolean }> {
  const { row, clientMessageId } = message;
  const { data, error } = await visitor.sb.from('conversation_messages').insert({
    conversation_id: row.conversation_id, sender_type: 'contact', body: message.body,
    metadata: {
      source: 'widget', visitor_id: visitor.visitorId, client_message_id: clientMessageId,
      kind: FORM_ANSWERS_KIND, v: 1, submission_id: row.id,
      ...(message.fileId ? { attachment_id: message.fileId } : {}),
      ...(ask.language.uiLanguage ? { ui_language: ask.language.uiLanguage } : {}),
      ...message.metadata,
    },
  }).select(MESSAGE_COLUMNS).single();
  if (data) return { row: data as StoredVisitorMessage, fresh: true };
  const prior = error?.code === '23505' ? await messageByClientId(visitor.sb, row.conversation_id!, clientMessageId) : null;
  if (!prior) throw new Error(`storing a form's answers: ${error?.message ?? 'no row'}`);
  return { row: prior, fresh: false };
}

async function deliver(
  visitor: Visitor, ask: FormAsk, message: StoredVisitorMessage, conversationId: string, locale: string, files = 0, toTeam = false,
): Promise<void> {
  await deliverVisitorMessage(visitor.config, visitor.sb, {
    workspaceId: visitor.workspaceId, conversationId, row: message, text: String(message.body ?? ''), senderName: null, attachmentCount: files,
    shownLocale: await visitorTextLocale(visitor.config, visitor.workspaceId, locale, visitor.req.headers['accept-language']),
    uiLanguage: ask.language.uiLanguage, toTeam, logTag: 'widget-form',
  });
}

/** Everything after the row, each step safe to take again. `toTeam`: the answers are for a person, and the AI does not answer them (a guided flow's form). */
export async function finishFormAnswer(visitor: Visitor, prepared: PreparedForm, kept: SubmissionRow, toTeam = false): Promise<SubmissionRow> {
  const { config, sb, workspaceId, visitorId } = visitor;
  const conversationId = kept.conversation_id!;
  const saves = savesOf(prepared);
  await storeMessageIdentity(config, sb, {
    workspaceId, visitorId, details: { name: saves.name ?? null, email: saves.email ?? null, phone: saves.phone ?? null },
    ipAddress: getClientIp(visitor.req), cfCountry: getClientCountry(visitor.req),
  });
  const { data: conversation, error } = await sb.from('conversations').select('contact_id, assigned_to').eq('id', conversationId).maybeSingle();
  if (error) throw new Error(`reading a conversation: ${error.message}`);
  let row = await linkSubmission(sb, kept, { contact_id: (conversation?.contact_id as string | null) ?? null });
  // Whoever has the conversation keeps it.
  if (saves.department && conversation && !conversation.assigned_to) {
    await patchConversationMetadata(config, conversationId, { department_id: saves.department }, workspaceId);
  }
  const fileId = row.answers.find((a) => a.type === 'attachment')?.value as string | undefined;
  const title = prepared.form ? (await prepared.ask.show(prepared.form)).title : '';
  const message = await storeAnswerMessage(visitor, prepared.ask, {
    row, clientMessageId: `form:${row.id}`, fileId,
    // A form of which nothing was filled in still leaves a line.
    body: formAnswersBody(title, row.answers, prepared.ask.words, row.language) || '—',
  });
  if (fileId && !(await attachUploadedFileToMessage(config, fileId, workspaceId, conversationId, message.row.id, { visitorId }))) {
    console.warn('[widget-forms] file not attached:', fileId, 'message', message.row.id);
  }
  if (message.fresh) await deliver(visitor, prepared.ask, message.row, conversationId, prepared.submit.locale, fileId ? 1 : 0, toTeam);
  row = await linkSubmission(sb, row, { message_id: message.row.id });
  return row;
}

/** POST /api/widget/forms/:id/submissions. */
export async function submitThreadForm(visitor: Visitor, formId: string, conversationId: string, submit: SubmitBody): Promise<ThreadAnswer> {
  const off = await closedChat(visitor);
  if (off) return off;
  const hash = submissionHash(formId, submit.answers);
  const existing = await readSubmission(visitor.sb, visitor.workspaceId, visitor.visitorId, { clientId: submit.client_submission_id });
  // An answer of another form of the page's has another route to its end.
  if (existing && (existing.form_id && existing.form_id !== formId || !existing.conversation_id)) return NOT_FOUND;
  if (existing) {
    if (existing.request_hash !== hash) return SUBMISSION_CHANGED;
    const form = existing.form_id ? await readWidgetForm(visitor.sb, visitor.workspaceId, existing.form_id) : null;
    const row = existing.message_id ? existing : await finishFormAnswer(visitor, {
      ask: await formAsk(visitor.config, visitor.req, visitor.workspaceId, existing.language), form, submit, hash, existing, answers: existing.answers,
    }, existing);
    return { submission: await forVisitor(visitor, row, form), message_id: row.message_id };
  }

  const conversation = await ownConversation(visitor, conversationId);
  if (!conversation) return NOT_FOUND;
  if (conversation.status === 'closed') return refuse(409, { error: 'conversation_closed' });
  const asked = await requestedForm(visitor, formId, conversationId);
  if (!asked) return NOT_FOUND;
  const ask = await formAsk(visitor.config, visitor.req, visitor.workspaceId, submit.locale);
  const withheld = withoutForms(ask, NOT_FOUND);
  if (withheld) return withheld;
  const checked = await checkAnswers(visitor, ask, asked.form, submit);
  if ('refused' in checked) return checked;
  const prepared: PreparedForm = { ask, form: asked.form, submit, hash, existing: null, answers: checked.answers };
  const kept = await keepSubmission(visitor, prepared, { contactId: conversation.contact_id, conversationId });
  if ('refused' in kept) return kept;
  const row = await finishFormAnswer(visitor, prepared, kept);
  return { submission: await forVisitor(visitor, row, asked.form), message_id: row.message_id };
}

export interface EditBody { client_edit_id: string; expected_revision: number; answers: Record<string, unknown>; locale: string }

const same = (a: FormAnswer | undefined, b: FormAnswer | undefined): boolean => JSON.stringify(a?.value) === JSON.stringify(b?.value);
const sameAnswers = (a: FormAnswer[], b: FormAnswer[]): boolean =>
  a.length === b.length && a.every((answer) => same(answer, b.find((other) => other.field === answer.field)));

/**
 * PATCH /api/widget/forms/submissions/:id: other answers to the fields that
 * allow it. The message is stored before the answers change, and taken back
 * when somebody else's change came first, so no change ever goes unsaid. The
 * message keeps what was asked for (`edit_hash`): the same edit sent again gets
 * the same answer, another one under its id is a conflict, never "saved".
 */
export async function editSubmission(visitor: Visitor, submissionId: string, edit: EditBody): Promise<ThreadAnswer> {
  const { sb, workspaceId } = visitor;
  const off = await closedChat(visitor);
  if (off) return off;
  const row = await readSubmission(sb, workspaceId, visitor.visitorId, { id: submissionId });
  const conversation = row?.conversation_id ? await ownConversation(visitor, row.conversation_id) : null;
  if (!row || !conversation) return NOT_FOUND;
  const clientMessageId = `edit:${edit.client_edit_id}`;
  const said = await messageByClientId(sb, conversation.id, clientMessageId);
  const form = row.form_id ? await readWidgetForm(sb, workspaceId, row.form_id) : null;
  const answer = async (current: SubmissionRow, messageId: string | null): Promise<ThreadAnswer> => ({
    submission: await forVisitor(visitor, current, form), message_id: messageId,
  });
  const change = contentHash([edit.expected_revision, edit.answers]);
  const conflict = async (current: SubmissionRow) => refuse(409, { error: 'form_conflict', submission: await forVisitor(visitor, current, form) });
  if (said && said.metadata?.edit_hash !== change) return conflict(row);
  if (said && row.revision !== edit.expected_revision) return answer(row, said.id);

  const over = refuse(409, { error: 'edit_over' });
  if (!mayChange(row, form, conversation.status)) return over;
  const ask = await formAsk(visitor.config, visitor.req, workspaceId, edit.locale);
  const withheld = withoutForms(ask, over);
  if (withheld) return withheld;
  if (row.revision !== edit.expected_revision) return conflict(row);

  const shown = await ask.show(form!);
  const fields = shown.fields.filter((f) => f.editable && Object.prototype.hasOwnProperty.call(edit.answers, f.id));
  const known = await knownWays(visitor);
  const answered = (type: FormAnswer['type']) => row.answers.some((a) => a.type === type);
  const read = readFormAnswers({ fields }, edit.answers, {
    today: new Date().toISOString().slice(0, 10), hasEmail: known.hasEmail || answered('email'), hasPhone: known.hasPhone || answered('phone'),
  });
  if (read.ok === false && departmentGone(shown, edit.answers, read)) return refuse(409, { error: 'form_changed', form: shown });
  if (read.ok === false) return refuse(400, { error: read.error, field: read.field, form: true });
  const before = new Map(row.answers.map((a) => [a.field, a]));
  const given = new Map(read.answers.map((a) => [a.field, a]));
  const changed = fields.filter((f) => !same(before.get(f.id), given.get(f.id)));
  if (!changed.length) return answer(row, row.message_id);

  const next = new Map(before);
  for (const f of changed) { const now = given.get(f.id); if (now) next.set(f.id, now); else next.delete(f.id); }
  // In the form's order; answers to fields it no longer has stay behind them.
  const order = new Map(form!.document.fields.map((f, i) => [f.id, i]));
  const answers = [...next.values()].sort((a, b) => (order.get(a.field) ?? 99) - (order.get(b.field) ?? 99));
  const lines = changed.map((f) => (given.has(f.id) ? formAnswersBody('', [given.get(f.id)!], ask.words, ask.language.id) : formAnswerLine(f.label, '—')));
  const message = await storeAnswerMessage(visitor, ask, {
    row, clientMessageId, body: [ask.words.edited, ...lines].join('\n'), metadata: { edited: true, edit_hash: change },
  });
  // Two edits under one id at once: only the first is said, and made.
  if (!message.fresh && message.row.metadata?.edit_hash !== change) return conflict(row);

  const { data, error } = await sb.from('widget_form_submissions')
    .update({ answers, revision: row.revision + 1, updated_at: new Date().toISOString() })
    .eq('id', row.id).eq('revision', row.revision).select(SUBMISSION_COLUMNS).maybeSingle();
  if (error || !data) {
    const current = error ? null : await readSubmission(sb, workspaceId, visitor.visitorId, { id: row.id });
    // The same change, sent twice at once: the other request made it.
    if (current && (!message.fresh || sameAnswers(current.answers, answers))) return answer(current, message.row.id);
    if (message.fresh) {
      const { error: dropError } = await sb.from('conversation_messages').delete().eq('id', message.row.id);
      if (dropError) console.warn('[widget-forms] a message of a change that was not made stays:', message.row.id, dropError.message);
    }
    if (error) throw new Error(`changing a form submission: ${error.message}`);
    return current ? conflict(current) : NOT_FOUND;
  }
  await deliver(visitor, ask, message.row, conversation.id, edit.locale);
  return answer(submissionOf(data), message.row.id);
}
