/** A form as it is being edited (FormEditor): its problems, its new parts and what the preview draws. */
import {
  FORM_LIMITS, cleanFormDocument, fieldHasOptions, fieldSaveTarget, newFormId, publicForm, readFormDocument,
  type FormDocument, type FormField, type FormFieldType, type FormOption, type FormPlacement, type FormProblem, type PublicForm,
} from '../../../shared/widgetForms';

export interface DraftProblem {
  problem: FormProblem;
  /** The field's id; absent for the form's own texts. */
  field?: string;
  /** `label`, `options.2`, `title`… */
  at?: string;
}

/**
 * Everything that keeps the form from being saved, by the server's own rule
 * (cleanFormDocument, which names one problem at a time): each field by
 * itself, then the form as a whole.
 */
export function draftProblems(document: FormDocument, placement: FormPlacement): DraftProblem[] {
  const problems: DraftProblem[] = [];
  for (const field of document.fields) {
    // A lone hidden field is no form for the chat; that is the whole form's to say.
    const read = cleanFormDocument({ title: '', intro: '', fields: [field] }, placement);
    if (read.ok === false && read.problem !== 'no_fields') problems.push({ problem: read.problem, field: read.field ?? field.id, at: read.at });
  }
  const whole = cleanFormDocument(document, placement);
  if (whole.ok === false && !(whole.field && problems.some((p) => p.field === whole.field))) {
    problems.push({ problem: whole.problem, field: whole.field, at: whole.at });
  }
  return problems;
}

/** Said while it is being typed; everything else once Save was pressed. */
export const SAID_AT_ONCE: ReadonlySet<FormProblem> = new Set(['sensitive_field', 'url_invalid', 'too_long', 'duplicate_save_target', 'marketing_required', 'too_large']);

/** An id no other part of the form has. */
function freshId(taken: readonly string[]): string {
  let id = '';
  do id = newFormId(crypto.getRandomValues(new Uint8Array(10))); while (taken.includes(id));
  return id;
}

export const newOption = (options: readonly FormOption[]): FormOption => ({ id: freshId(options.map((o) => o.id)), label: '' });

/** `label`: the one field whose question is always the same (contact_preference). */
export function newField(type: FormFieldType, taken: readonly FormField[], label = ''): FormField {
  const field: FormField = { id: freshId(taken.map((f) => f.id)), type, label, state: 'optional' };
  if (fieldHasOptions(type)) {
    const first = newOption([]);
    field.options = [first, newOption([first])];
  }
  if (type === 'date') field.range = 'any';
  if (type === 'agreement') field.purpose = 'terms';
  // What a person expects of an address or a number they are asked for.
  if (type === 'email' || type === 'phone') {
    const target = fieldSaveTarget(type)!;
    if (!taken.some((f) => f.saveTo === target)) field.saveTo = target;
  }
  return field;
}

export function moved<T>(list: readonly T[], from: number, to: number): T[] {
  const next = [...list];
  const [one] = next.splice(from, 1);
  next.splice(to, 0, one);
  return next;
}

/** What visitors would get of the draft: a part that is not finished yet is left out, as on the server. */
export function draftPublicForm(id: string, document: FormDocument, placement: FormPlacement, context: { attachments: boolean; departments: readonly FormOption[] }): PublicForm {
  return publicForm({ id, revision: 1, document: readFormDocument(document, placement) }, context);
}

export const fieldsLeft = (document: FormDocument): boolean => document.fields.length < FORM_LIMITS.fields;
