/**
 * Sending a form into a chat (docs/visitor-widget/P3A.md §4.6): an ordinary
 * message whose text is the form in words, for every reader that knows no form
 * (the phone apps, mail, an older widget), and whose metadata names it. The
 * words are the workspace's own: which language to show is each reader's to
 * decide.
 *
 * POST /api/conversations/send-message { form_id } writes it, with everything
 * a send does.
 */
import type { ServerConfig } from '../../../config.js';
import type { ServiceClient } from '../../../supabase.js';
import { ADVANCED_FORMS_KEY, FORM_REQUEST_KIND, isFieldAsked, type FormRequestMeta } from '../../../../shared/widgetForms.js';
import { resolveWidgetVisibleDepartments } from '../../calls/departments.js';
import { getWorkspaceWidgetSnapshot } from '../configSnapshot.js';
import { FORMS_UNREADABLE, formsPlan, readWidgetForm } from './ask.js';
import type { WidgetForm } from './store.js';

export interface FormRequestMessage { body: string; metadata: FormRequestMeta }

/** The message of a form, or null when nothing of it is asked now. */
async function requestMessage(config: ServerConfig, workspaceId: string, form: WidgetForm, attachments: boolean): Promise<FormRequestMessage | null> {
  const { document } = form;
  const departments = document.fields.some((f) => f.type === 'department' && f.state !== 'hidden')
    ? (await resolveWidgetVisibleDepartments(config, workspaceId, 'chat')).map((d) => ({ id: d.id, label: d.name })) : [];
  const asked = document.fields.filter((f) => isFieldAsked(f, { attachments, departments }));
  if (!asked.length) return null;
  return {
    body: [document.title, document.intro, ...asked.map((f) => f.label)].filter(Boolean).join('\n'),
    metadata: { kind: FORM_REQUEST_KIND, v: 1, form_id: form.id },
  };
}

/**
 * `chat` form `formId` as a message, or why not: the plan has no forms or could
 * not be read, else there is no such form (none, switched off, or it asks
 * nothing). Throws when unreadable.
 */
export async function formRequestFor(
  config: ServerConfig, sb: ServiceClient, workspaceId: string, formId: string,
): Promise<{ message: FormRequestMessage } | { refused: { status: number; body: Record<string, unknown> } }> {
  const [form, snap] = await Promise.all([readWidgetForm(sb, workspaceId, formId), getWorkspaceWidgetSnapshot(config, workspaceId)]);
  const plan = formsPlan(snap);
  if (plan === 'unreadable') return { refused: FORMS_UNREADABLE };
  if (plan === 'off') return { refused: { status: 403, body: { error: 'plan_upgrade_required', denied: [ADVANCED_FORMS_KEY] } } };
  const message = form?.enabled && form.placement === 'chat'
    ? await requestMessage(config, workspaceId, form, snap.settings?.attachments_enabled === true) : null;
  return message ? { message } : { refused: { status: 404, body: { error: 'form_not_found' } } };
}
