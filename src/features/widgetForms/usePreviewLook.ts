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
import { FORM_WORDS, type FormWordKey } from '../../../shared/widgetFormWords';
import { FLOW_WORDS, type FlowWordKey } from '../../../shared/widgetFlowWords';
import { TICKET_WORDS, type TicketWordKey } from '../../../shared/widgetTicketWords';
import type { PreviewLook } from './previewDocument';

/** Only the template's id is read here: no plan gives or takes one. */
const NO_OPTIONS = { quickTopics: false, booking: false, queuePlace: false, flows: false };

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
function usePackWords<K extends string>(language: string, section: 'form' | 'flow' | 'ticket', table: Readonly<Record<'en' | 'fa' | 'tr', Readonly<Record<K, string>>>>): Record<K, string> | undefined {
  const pack = useVisitorPack(language);
  return useMemo(() => {
    if (Object.prototype.hasOwnProperty.call(table, language)) return { ...table[language as 'en' | 'fa' | 'tr'] };
    if (pack === undefined) return undefined;
    const words = pack?.[section] as Partial<Record<K, string>> | undefined;
    return words && (Object.keys(table.en) as K[]).every((key) => words[key]) ? { ...table.en, ...words } : { ...table.en };
  }, [language, pack, section, table]);
}
export const usePreviewWords = (language: string): Record<FormWordKey, string> | undefined => usePackWords(language, 'form', FORM_WORDS);
export const usePreviewFlowWords = (language: string): Record<FlowWordKey, string> | undefined => usePackWords(language, 'flow', FLOW_WORDS);
export const usePreviewTicketWords = (language: string): Record<TicketWordKey, string> | undefined => usePackWords(language, 'ticket', TICKET_WORDS);
