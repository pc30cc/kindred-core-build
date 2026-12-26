/** What ModulePreview draws with: the look visitors see now, and the platform's words in their language. */
import { useMemo } from 'react';
import { useTranslation } from '@/i18n';
import { useEdition } from '@/hooks/useEdition';
import { useVisitorPack } from '@/lib/visitorPacks';
import { useWidgetSettings } from '@/hooks/useWidgetSettings';
import { effectiveWorkspaceTemplate, useWorkspaceWidgetCatalog } from '@/hooks/useWidgetCatalog';
import { usePlanAccess } from '@/hooks/useEntitlements';
import { useLauncherKit } from '@/components/app/widget/launcherKit';
import { drawableTemplateOptions } from '@/components/app/widget/topicDraft';
import { widgetAccentColor } from '../../../shared/widgetColor';
import { visitorLanguage } from '../../../shared/visitorLanguages';
import { FORM_WORDS, type FormWordKey, type FormWordLocale } from '../../../shared/widgetFormWords';
import type { PreviewLook } from './previewDocument';

/** Only the template's id is read here: no plan gives or takes one. */
const NO_OPTIONS = { quickTopics: false, booking: false, queuePlace: false };

/** The template and the colour visitors see now. */
export function usePreviewLook(workspaceId: string | undefined, language: string): PreviewLook {
  const { locale } = useTranslation();
  const { edition } = useEdition();
  const { kit } = useLauncherKit();
  const { data: settings } = useWidgetSettings(workspaceId);
  const { data: catalog } = useWorkspaceWidgetCatalog(workspaceId, locale);
  const appearance = usePlanAccess(workspaceId).feature('widget_appearance');
  return useMemo(() => ({
    templateId: effectiveWorkspaceTemplate(catalog, edition, settings?.widget_template_id, drawableTemplateOptions(settings?.widget_template_options), appearance, NO_OPTIONS).id,
    accent: widgetAccentColor(settings?.primary_color, kit),
    locale: language,
    intl: visitorLanguage(language)?.intl ?? language,
    dir: visitorLanguage(language)?.dir ?? 'ltr',
  }), [catalog, edition, settings, appearance, kit, language]);
}

/**
 * The platform's words in a visitor's language, as the server sends them
 * (server/services/widget/visitorWords.ts): a pack's whole section, or
 * English. Undefined while the pack loads.
 */
export function usePreviewWords(language: string): Record<FormWordKey, string> | undefined {
  const pack = useVisitorPack(language);
  return useMemo(() => {
    if (Object.prototype.hasOwnProperty.call(FORM_WORDS, language)) return { ...FORM_WORDS[language as FormWordLocale] };
    if (pack === undefined) return undefined;
    const words = pack?.form;
    return words && Object.keys(FORM_WORDS.en).every((key) => words[key]) ? { ...FORM_WORDS.en, ...words } : { ...FORM_WORDS.en };
  }, [language, pack]);
}
