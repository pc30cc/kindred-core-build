/**
 * The workspace's own texts on the call widget in the visitor's language
 * (docs/visitor-widget/P2D.md §5.4): department names, the pre-call form, the
 * display name and the custom words.
 *
 * The bootstrap's cache entry has no language: it holds the originals and
 * which languages have a published translation. The texts are laid over a copy
 * for each request, and only for one of those languages.
 */
import type { ServerConfig } from '../../config.js';
import { visitorLanguage } from '../../../shared/visitorLanguages.js';
import { optionField } from '../contentTranslation/hash.js';
import { visitorContentLanguage } from '../contentTranslation/languages.js';
import { originalOf } from '../contentTranslation/originals.js';
import { contentTextsFor, NO_CONTENT_TEXTS, publishedContentLanguages, type ContentTexts } from '../contentTranslation/resolve.js';
import { getWorkspaceWidgetSnapshot } from '../widget/configSnapshot.js';
import type { CallWidgetFormField } from './presentation.js';

type Department = { id: string; name: string; sort_order: number };

/** What of the bootstrap the workspace wrote. */
export interface CallContentParts {
  display_name: string | null;
  departments: { voice: Department[]; video: Department[]; callback: Department[] };
  form: CallWidgetFormField[];
  custom_texts: Record<string, Record<string, string>>;
}

export interface CallContentLanguages {
  /** The widget's languages that have a published text; never empty. */
  languages: string[];
  /** Whose words are the original of a per-language text, first to last. */
  originals: Array<string | null>;
}

/** For the bootstrap's cached part: null without a published text a visitor may be given, which is most workspaces. */
export async function callContentLanguages(
  config: ServerConfig, workspaceId: string,
  widget: { available: readonly string[]; defaultLocale: string | null; departments: boolean },
): Promise<CallContentLanguages | null> {
  const published = await publishedContentLanguages(config, workspaceId,
    ['call_form', 'call_text', 'call_name', ...(widget.departments ? ['department'] : [])]);
  const offered = await Promise.all(published.filter((id) => widget.available.includes(id))
    .map((id) => visitorContentLanguage(config, workspaceId, id)));
  const languages = offered.filter((id): id is string => !!id).sort();
  if (!languages.length) return null;
  const settings = (await getWorkspaceWidgetSnapshot(config, workspaceId).catch(() => null))?.settings as { locale?: unknown } | null | undefined;
  return { languages, originals: [visitorLanguage(settings?.locale)?.id ?? null, widget.defaultLocale] };
}

/**
 * The language a visitor is given: the one they picked when the widget has
 * it, else the widget's own (runtime.js pickLocale and l.js guessedLocale say
 * the same). The original's where nothing is published in it.
 */
export function callContentTexts(
  config: ServerConfig, workspaceId: string, content: CallContentLanguages,
  i18n: { available_locales: readonly string[]; default_locale: string }, asked: unknown,
): Promise<ContentTexts> {
  const picked = typeof asked === 'string' ? visitorLanguage(asked.slice(0, 35))?.id : undefined;
  const language = picked && i18n.available_locales.includes(picked) ? picked : i18n.default_locale;
  return content.languages.includes(language) ? contentTextsFor(config, workspaceId, language) : Promise.resolve(NO_CONTENT_TEXTS);
}

/** The parts with the translations in place; the owner's own words of the language win. `value` and `id` are never touched. */
export function callContentIn(texts: ContentTexts, parts: CallContentParts, originals: CallContentLanguages['originals']): CallContentParts {
  if (texts === NO_CONTENT_TEXTS) return parts;
  const named = (list: Department[]) => list.map((d) => ({ ...d, name: texts.text('department', d.id, 'name', d.name) }));
  const own = parts.custom_texts[texts.language] ?? {};
  const words: Record<string, string> = { ...own };
  for (const key of new Set(Object.values(parts.custom_texts).flatMap((table) => Object.keys(table ?? {})))) {
    if (own[key]?.trim()) continue;
    // The very original the editor translates (kinds/callWidget.ts): the consent sentence is compared with it.
    const original = originalOf(Object.fromEntries(Object.entries(parts.custom_texts).map(([id, table]) => [id, table?.[key]])), originals);
    const text = texts.find('call_text', '', key, original?.source);
    if (text) words[key] = text;
  }
  return {
    display_name: texts.text('call_name', '', 'display_name', parts.display_name),
    departments: { voice: named(parts.departments.voice), video: named(parts.departments.video), callback: named(parts.departments.callback) },
    form: parts.form.map((field) => ({
      ...field,
      label: texts.text('call_form', field.id, 'label', field.label),
      ...(field.placeholder ? { placeholder: texts.text('call_form', field.id, 'placeholder', field.placeholder) } : {}),
      ...(field.options ? {
        options: field.options.map((o) => ({ ...o, label: texts.text('call_form', field.id, optionField(o.value), o.label) })),
      } : {}),
    })),
    custom_texts: Object.keys(words).length ? { ...parts.custom_texts, [texts.language]: words } : parts.custom_texts,
  };
}
