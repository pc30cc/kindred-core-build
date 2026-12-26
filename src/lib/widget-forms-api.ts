/**
 * The workspace's own forms and what visitors answered
 * (server/routes/widgetForms.ts; docs/visitor-widget/P3A.md §4.2). Errors are
 * AiAgentApiError: `code` is the server's; a `form_invalid` names its problem
 * and field in the body, a `form_conflict` carries the form as it is now.
 */
import { AiAgentApiError, jsonFetch } from './ai-agent/client';
import {
  FORM_PROBLEMS, readFormDocument, storedFormAnswers,
  type FormAnswer, type FormDocument, type FormPlacement, type FormProblem,
} from '../../shared/widgetForms';

export interface WidgetForm {
  id: string;
  placement: FormPlacement;
  name: string;
  enabled: boolean;
  revision: number;
  document: FormDocument;
}

export interface WidgetFormsList {
  /** The plan has the forms. */
  available: boolean;
  forms: WidgetForm[];
}

export interface FormSubmission {
  id: string;
  form_id: string | null;
  form_name: string;
  placement: FormPlacement;
  answers: FormAnswer[];
  language: string;
  /** Of the answers: above 1 once the visitor changed them. */
  revision: number;
  conversation_id: string | null;
  message_id: string | null;
  attachment?: { id: string; file_name: string; status: string } | null;
  created_at: string;
  updated_at: string;
}

/** Rows of one page of GET …/submissions. */
export const SUBMISSIONS_PAGE = 50;

export type SubmissionsOf = { conversationId: string } | { contactId: string };

const base = (workspaceId: string) => `/api/widget-forms/${encodeURIComponent(workspaceId)}`;
const send = <T>(method: string, url: string, body?: unknown) =>
  jsonFetch<T>(url, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

/** Read as the editor could have saved it, whatever the answer holds. */
const formOf = (form: WidgetForm): WidgetForm => ({ ...form, document: readFormDocument(form.document, form.placement) });

export const widgetFormsApi = {
  list: async (workspaceId: string, signal?: AbortSignal): Promise<WidgetFormsList> => {
    const { available, forms } = await jsonFetch<WidgetFormsList>(base(workspaceId), { signal });
    return { available: available === true, forms: (forms ?? []).map(formOf) };
  },

  create: async (workspaceId: string, form: { placement: FormPlacement; name: string; enabled: boolean; document: FormDocument }) =>
    formOf((await send<{ form: WidgetForm }>('POST', base(workspaceId), form)).form),

  update: async (workspaceId: string, id: string, change: { expected_revision: number; name?: string; enabled?: boolean; document?: FormDocument }) =>
    formOf((await send<{ form: WidgetForm }>('PUT', `${base(workspaceId)}/${encodeURIComponent(id)}`, change)).form),

  remove: (workspaceId: string, id: string) => send<{ ok: true }>('DELETE', `${base(workspaceId)}/${encodeURIComponent(id)}`),

  submissions: async (workspaceId: string, of: SubmissionsOf, before?: string, signal?: AbortSignal): Promise<FormSubmission[]> => {
    const query = new URLSearchParams('conversationId' in of ? { conversation_id: of.conversationId } : { contact_id: of.contactId });
    if (before) query.set('before', before);
    const { submissions } = await jsonFetch<{ submissions: FormSubmission[] }>(`${base(workspaceId)}/submissions?${query}`, { signal });
    return (submissions ?? []).map((s) => ({ ...s, answers: storedFormAnswers(s.answers) }));
  },
};

export const formErrorCode = (err: unknown): string => (err instanceof AiAgentApiError && err.code) || 'generic';

/** What a 400 `form_invalid` says is wrong, and where. */
export function refusedPart(err: unknown): { problem: FormProblem; field?: string; at?: string } | null {
  if (formErrorCode(err) !== 'form_invalid') return null;
  const body = (err as AiAgentApiError).body as { problem?: unknown; field?: unknown; at?: unknown } | null;
  const problem = FORM_PROBLEMS.find((one) => one === body?.problem) ?? 'invalid';
  return { problem, ...(typeof body?.field === 'string' ? { field: body.field } : {}), ...(typeof body?.at === 'string' ? { at: body.at } : {}) };
}

/** The form somebody else saved meanwhile (409 `form_conflict`). */
export function conflictingForm(err: unknown): WidgetForm | null {
  if (formErrorCode(err) !== 'form_conflict') return null;
  const form = ((err as AiAgentApiError).body as { form?: WidgetForm } | null)?.form;
  return form && typeof form.id === 'string' ? formOf(form) : null;
}
