/**
 * "Fill with examples" on the template card (shared/widgetStarterPresets.ts;
 * the platform's own workspace only, GET …/templates `starterExamples`).
 *
 * The examples go into the page's draft and stay there: unlike every other
 * edit of the page they are not saved on their own, so visitors get nothing
 * of them until the person presses Save. Undo puts back the options the draft
 * had before, or the stored ones.
 */
import { useCallback, useState } from 'react';
import type { WidgetSettings } from '@/types/models';
import type { WidgetSettingsDraft } from '@/hooks/useWidgetSettingsDraft';
import { chatTemplateOptionKeys, type ChatTemplateOptions } from '../../../../shared/chatTemplateCatalog';
import { widgetStarterPreset } from '../../../../shared/widgetStarterPresets';
import type { Edition } from '../../../../shared/edition';

export function useStarterExamples(
  { live, draft, setDraft, setField, setFields, flush }: WidgetSettingsDraft,
  { edition, locale, templateId }: { edition: Edition; locale: string; templateId: string },
) {
  /** What the draft held before the examples (`drafted: false`: nothing, the stored options showed). */
  const [before, setBefore] = useState<{ drafted: boolean; options: unknown } | null>(null);

  const fill = useCallback(() => {
    // An edit still waiting for its delay is the person's own: saved first.
    flush();
    setBefore({ drafted: 'widget_template_options' in draft, options: draft.widget_template_options });
    const preset = widgetStarterPreset(edition, locale);
    const keys = chatTemplateOptionKeys(templateId);
    const next: ChatTemplateOptions = { ...((live.widget_template_options ?? {}) as ChatTemplateOptions) };
    if (keys.includes('topics')) next.topics = preset.topics;
    if (keys.includes('askExamples')) next.askExamples = preset.askExamples;
    // The example topics are for the home screen too, where the template can show them there.
    if (keys.includes('homeTopics')) next.homeTopics = true;
    setFields({ widget_template_options: next } as Partial<WidgetSettings>, { draftOnly: true });
  }, [draft, edition, flush, live.widget_template_options, locale, setFields, templateId]);

  const save = useCallback(() => {
    setBefore(null);
    setField('widget_template_options', live.widget_template_options ?? {}, 0);
  }, [live.widget_template_options, setField]);

  const undo = useCallback(() => {
    if (!before) return;
    setDraft((prev) => {
      const next = { ...prev } as Record<string, unknown>;
      if (before.drafted) next.widget_template_options = before.options;
      else delete next.widget_template_options;
      return next as Partial<WidgetSettings>;
    });
    setBefore(null);
  }, [before, setDraft]);

  return { pending: before !== null, fill, save, undo };
}
