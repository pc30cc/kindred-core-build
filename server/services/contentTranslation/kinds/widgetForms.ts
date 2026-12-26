/** The widget's forms: their title and the line under it, and each field's words. What is hidden is not asked, and not listed. */
import { getServiceClient } from '../../../supabase.js';
import { FORM_LIMITS, formFieldItemId, formLabelField } from '../../../../shared/widgetForms.js';
import { readWidgetForms } from '../../widget/forms/store.js';
import { registerContentKind, type ContentText } from '../registry.js';

registerContentKind({
  id: 'widget_form',
  screen: () => 'widget?tab=prechat',
  async list({ config, workspaceId, itemId }) {
    const forms = await readWidgetForms(getServiceClient(config), workspaceId);
    const texts = forms.flatMap((form): ContentText[] => {
      const { document } = form;
      const own = (field: 'title' | 'intro', max: number, format: 'label' | 'text', key: string): ContentText[] => (document[field]
        ? [{ itemId: form.id, field, source: document[field], max, format, label: { key: `contentTranslation.fields.${key}`, params: { name: form.name } } }] : []);
      return [
        ...own('title', FORM_LIMITS.title, 'label', 'formTitle'),
        ...own('intro', FORM_LIMITS.intro, 'text', 'formIntro'),
        ...document.fields.filter((f) => f.state !== 'hidden').flatMap((f): ContentText[] => {
          const item = formFieldItemId(form.id, f.id);
          const agreed = f.type === 'agreement';
          const params = { name: form.name, field: f.label };
          return [
            { itemId: item, field: formLabelField(f.type), source: f.label, max: agreed ? FORM_LIMITS.agreement : FORM_LIMITS.label, format: agreed ? 'text' : 'label', label: { key: `contentTranslation.fields.${agreed ? 'formAgreement' : 'formField'}`, params } },
            ...(f.help ? [{ itemId: item, field: 'help', source: f.help, max: FORM_LIMITS.help, format: 'text' as const, label: { key: 'contentTranslation.fields.formHelp', params } }] : []),
            ...(f.placeholder ? [{ itemId: item, field: 'placeholder', source: f.placeholder, max: FORM_LIMITS.placeholder, format: 'label' as const, label: { key: 'contentTranslation.fields.formPlaceholder', params } }] : []),
            ...(f.options ?? []).map((o) => ({ itemId: item, field: `o.${o.id}`, source: o.label, max: FORM_LIMITS.option, format: 'label' as const, label: { key: 'contentTranslation.fields.formOption', params } })),
          ];
        }),
      ];
    });
    return { texts: itemId ? texts.filter((t) => t.itemId === itemId) : texts };
  },
});
