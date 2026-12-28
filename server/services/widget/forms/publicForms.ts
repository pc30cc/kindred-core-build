/**
 * What GET /api/widget/config says of the workspace's forms
 * (docs/visitor-widget/P3A.md §4): the fields after the pre-chat form's and
 * the leave-a-message form's own, and the words every form needs. The whole
 * key is absent for a workspace without a form that is on, or without the plan.
 */
import type { ContentTexts } from '../../contentTranslation/resolve.js';
import { ADVANCED_FORMS_KEY, isFieldAsked, publicForm, type FormOption, type PublicForm } from '../../../../shared/widgetForms.js';
import type { WidgetEntitlements } from '../entitlements.js';
import { visitorFormWords } from '../visitorWords.js';
import type { WidgetForm } from './store.js';

/** What the snapshot keeps: the forms that are on, and the departments a form may ask for (their own names). */
export interface SnapshotForms { forms: WidgetForm[]; departments: FormOption[] }
export const NO_SNAPSHOT_FORMS: SnapshotForms = Object.freeze({ forms: [], departments: [] });

/** Whether the plan has the forms: read as "no" when it cannot be read (they are new; the forms of before never depend on it). */
export const planHasForms = (entitlements: Pick<WidgetEntitlements, 'features'> | null | undefined): boolean =>
  entitlements?.features[ADVANCED_FORMS_KEY] === true;

export function asPublicForm(form: WidgetForm, input: { departments: readonly FormOption[]; attachments: boolean; texts: ContentTexts }): PublicForm {
  return publicForm(form, {
    attachments: input.attachments,
    departments: input.departments.map((d) => ({ id: d.id, label: input.texts.text('department', d.id, 'name', d.label) })),
    text: (item, field, original) => input.texts.text('widget_form', item, field, original),
  });
}

/** The pre-chat form of the workspace's own whose fields are asked now, or null. Where the plan asks no pre-chat form, its extra fields are not asked either. */
export function askedPrechatForm(snap: { forms: SnapshotForms; entitlements: Pick<WidgetEntitlements, 'features'> | null | undefined }): WidgetForm | null {
  if (!planHasForms(snap.entitlements) || snap.entitlements?.features.widget_prechat_form === false) return null;
  const form = snap.forms.forms.find((f) => f.placement === 'prechat');
  return form?.document.fields.some((field) => isFieldAsked(field, { attachments: false, departments: snap.forms.departments })) ? form : null;
}

export interface PublicFormsConfig {
  words: Record<string, string>;
  styleUrl: string | null;
  /** Absent when the workspace has none, or when nothing of it is asked now. */
  prechat?: PublicForm;
  offline?: PublicForm;
}

export function publicFormsConfig(input: {
  snapshot: SnapshotForms;
  entitlements: Pick<WidgetEntitlements, 'features'> | null | undefined;
  attachments: boolean;
  texts: ContentTexts;
  language: string;
  styleUrl: string | null;
}): PublicFormsConfig | null {
  const { forms } = input.snapshot;
  if (!forms.length || !planHasForms(input.entitlements)) return null;
  const drawn = (form: WidgetForm | null | undefined): PublicForm | null => {
    const shown = form ? asPublicForm(form, { departments: input.snapshot.departments, attachments: input.attachments, texts: input.texts }) : null;
    return shown?.fields.length ? shown : null;
  };
  const prechat = drawn(askedPrechatForm({ forms: input.snapshot, entitlements: input.entitlements }));
  const offline = drawn(forms.find((f) => f.placement === 'offline'));
  if (!prechat && !offline && !forms.some((f) => f.placement === 'chat')) return null;
  return {
    words: visitorFormWords(input.language).words,
    styleUrl: input.styleUrl,
    ...(prechat ? { prechat } : {}),
    ...(offline ? { offline } : {}),
  };
}
