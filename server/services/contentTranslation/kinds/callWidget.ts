/** The call widget's form, its own words (the consent sentence too) and its name. */
import { CONTENT_FIELD } from '../../../../shared/contentTranslation.js';
import { normalizeCallWidgetFormSchema } from '../../callCenter/presentation.js';
import { findWorkspaceSettings } from '../../callCenter/settings.js';
import { optionField } from '../hash.js';
import { originalOf } from '../originals.js';
import { registerContentKind, type ContentText } from '../registry.js';
import { workspaceLanguage } from './chatWidget.js';

const FIELDS = 'contentTranslation.fields';
const screen = () => 'call-center/settings';

registerContentKind({
  id: 'call_form',
  screen,
  async list({ config, workspaceId, itemId }) {
    const settings = await findWorkspaceSettings(config, workspaceId);
    return {
      texts: normalizeCallWidgetFormSchema(settings?.pre_call_form_schema).filter((f) => !itemId || f.id === itemId).flatMap((field): ContentText[] => {
        const common = { itemId: field.id, format: 'label' as const };
        const name = { name: field.label };
        // A value is what is submitted: an option is its label, and a value given twice is one text.
        const options = new Map((field.options ?? []).map((o) => [optionField(o.value), o.label]));
        return [
          { ...common, field: 'label', source: field.label, max: 120, label: { key: `${FIELDS}.callFieldLabel`, params: name } },
          ...(field.placeholder ? [{ ...common, field: 'placeholder', source: field.placeholder, max: 160, label: { key: `${FIELDS}.callFieldPlaceholder`, params: name } }] : []),
          ...[...options].map(([key, source]) => ({ ...common, field: key, source, max: 120, label: { key: `${FIELDS}.callFieldOption`, params: name } })),
        ];
      }),
    };
  },
});

registerContentKind({
  id: 'call_text',
  screen,
  async list({ config, workspaceId }) {
    const [settings, language] = await Promise.all([findWorkspaceSettings(config, workspaceId), workspaceLanguage(config, workspaceId)]);
    const words = settings?.widget_custom_texts ?? {};
    const keys = [...new Set(Object.values(words).flatMap((of) => Object.keys(of ?? {})))].filter((key) => CONTENT_FIELD.test(key));
    return {
      texts: keys.flatMap((field): ContentText[] => {
        const original = originalOf(Object.fromEntries(Object.entries(words).map(([l, of]) => [l, of?.[field]])), [language, settings?.widget_default_locale]);
        return original ? [{ itemId: '', field, ...original, max: 200, format: 'label', label: { key: `${FIELDS}.callText`, params: { name: field } } }] : [];
      }),
    };
  },
});

registerContentKind({
  id: 'call_name',
  screen,
  async list({ config, workspaceId }) {
    const source = (await findWorkspaceSettings(config, workspaceId))?.display_name;
    // Its own screen sets no limit.
    return { texts: source?.trim() ? [{ itemId: '', field: 'display_name', source, max: Math.max(200, source.length), format: 'name', label: { key: `${FIELDS}.callName` } }] : [] };
  },
});
