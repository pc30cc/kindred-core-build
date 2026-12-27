/**
 * A form as it is asked of one visitor now (docs/visitor-widget/P3A.md §4):
 * read from the database, not from the widget's cached config, so that an
 * answer is held to the form as it is, with the departments, the files and the
 * published texts of this moment. For whoever answers one: the pre-chat and
 * the leave-a-message form, and a form in a chat.
 */
import type { Request } from 'express';
import type { ServerConfig } from '../../../config.js';
import type { ServiceClient } from '../../../supabase.js';
import type { PublicForm } from '../../../../shared/widgetForms.js';
import type { FormWordKey } from '../../../../shared/widgetFormWords.js';
import { resolveWidgetVisibleDepartments } from '../../calls/departments.js';
import { answerLanguage, answerTexts, type AnswerLanguage } from '../answerLanguage.js';
import { getWorkspaceWidgetSnapshot, type WorkspaceWidgetSnapshot } from '../configSnapshot.js';
import { visitorFormWords } from '../visitorWords.js';
import { asPublicForm, planHasForms } from './publicForms.js';
import { isFormsTableMissing, WIDGET_FORM_COLUMNS, widgetFormOf, type WidgetForm } from './store.js';

/** One form of the workspace, on or off, or null. None before migration 462. Throws when it cannot be read. */
export async function readWidgetForm(sb: ServiceClient, workspaceId: string, formId: string): Promise<WidgetForm | null> {
  const { data, error } = await sb.from('widget_forms').select(WIDGET_FORM_COLUMNS).eq('workspace_id', workspaceId).eq('id', formId).maybeSingle();
  if (error) {
    if (isFormsTableMissing(error)) return null;
    throw new Error(`reading a widget form: ${error.message}`);
  }
  return data ? widgetFormOf(data as Record<string, unknown>) : null;
}

/**
 * Whether the workspace's plan has its forms. A plan that could not be read
 * gives none, as everywhere, but is no "no" either: the request is refused for
 * now (FORMS_UNREADABLE) and whoever sent it keeps what they entered.
 */
export function formsPlan(snap: Pick<WorkspaceWidgetSnapshot, 'entitlements'>): 'on' | 'off' | 'unreadable' {
  if (planHasForms(snap.entitlements)) return 'on';
  return !snap.entitlements || snap.entitlements.degraded ? 'unreadable' : 'off';
}
export const FORMS_UNREADABLE = { status: 503, body: { error: 'entitlements_unavailable', retryable: true } };

export interface FormAsk {
  snap: WorkspaceWidgetSnapshot;
  language: AnswerLanguage;
  words: Record<FormWordKey, string>;
  /** The form as this visitor is shown it. */
  show(form: WidgetForm): Promise<PublicForm>;
}

export async function formAsk(config: ServerConfig, req: Request, workspaceId: string, locale: unknown): Promise<FormAsk> {
  const snap = await getWorkspaceWidgetSnapshot(config, workspaceId);
  const language = await answerLanguage(config, req, snap, locale);
  return {
    snap,
    language,
    words: visitorFormWords(language.id).words,
    async show(form) {
      const asksDepartment = form.document.fields.some((f) => f.type === 'department' && f.state !== 'hidden');
      const [texts, departments] = await Promise.all([
        answerTexts(config, workspaceId, snap, language.id),
        asksDepartment ? resolveWidgetVisibleDepartments(config, workspaceId, 'chat') : [],
      ]);
      return asPublicForm(form, {
        departments: departments.map((d) => ({ id: d.id, label: d.name })),
        attachments: snap.settings?.attachments_enabled === true,
        texts,
      });
    },
  };
}
