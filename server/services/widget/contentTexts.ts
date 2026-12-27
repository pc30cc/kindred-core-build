/**
 * The workspace's published translations laid over what the chat widget is
 * given (docs/visitor-widget/P2D.md §5.2). Each text: the owner's own words in
 * exactly this language, then the translation, then the original as before.
 *
 * Nothing here runs without a translation: every function hands back the very
 * object it was given for NO_CONTENT_TEXTS, so that the answer keeps its bytes.
 */
import type { ChatTemplateOptions } from '../../../shared/chatTemplateCatalog.js';
import { contentTranslationMax } from '../../../shared/contentTranslation.js';
import type { HomeCardText, PublicHomeCardsInput } from '../../../shared/widgetHomeCards.js';
import { labelItemId } from '../contentTranslation/hash.js';
import { originalOf } from '../contentTranslation/originals.js';
import { NO_CONTENT_TEXTS, type ContentTexts } from '../contentTranslation/resolve.js';
import { sanitizeSmartText, SMART_TEXT_MAX, type PublicSmartRule } from './smartEngagement.js';

/** What a translation of a per-language text was made from, as its editor chooses it (originals.ts), or ''. `also`: the language after the workspace's own. */
export function originalWords(texts: Pick<ContentTexts, 'own'>, map: unknown, legacy?: unknown, also?: string): string {
  return originalOf(map, [texts.own, also], legacy)?.source ?? '';
}

/**
 * Topics and example questions. A topic's label is what is shown, sent and
 * looked up again (`ctx.openTopic`), so it changes in one place, here; one
 * that would read as another topic already does stays in the original.
 */
export function contentTemplateOptions<T extends Pick<ChatTemplateOptions, 'topics' | 'askExamples'>>(texts: ContentTexts, options: T): T {
  if (texts === NO_CONTENT_TEXTS || (!options.topics?.length && !options.askExamples?.length)) return options;
  const taken = new Set(options.topics?.map((topic) => topic.label));
  return {
    ...options,
    ...(options.topics ? {
      topics: options.topics.map((topic) => {
        const item = labelItemId(topic.label);
        const said = texts.find('topic', item, 'label', topic.label);
        const label = said && !taken.has(said) ? said : topic.label;
        taken.add(label);
        const fallback = texts.text('topic', item, 'fallback', topic.fallback);
        return { ...topic, label, ...(fallback ? { fallback } : {}) };
      }),
    } : {}),
    ...(options.askExamples ? {
      askExamples: options.askExamples.map((text) => texts.text('ask_example', labelItemId(text), 'text', text)),
    } : {}),
  };
}

/** publicHomeCards' `words`: the exact language before the card's own fallbacks. */
export function contentCardWords(texts: ContentTexts, language: string): PublicHomeCardsInput['words'] {
  if (texts === NO_CONTENT_TEXTS) return undefined;
  return (cardId: string, field: string, own: HomeCardText) =>
    (own as Record<string, string | undefined>)[language] || texts.find('home_card', cardId, field, originalWords(texts, own));
}

const RULE_FIELDS = [['title', 'title', 'label'], ['body', 'body', 'template'], ['cta_label', 'cta', 'label']] as const;

/**
 * Smart Engagement: a rule with a translation carries that language's words
 * alone, under the base tag, which is what the engine looks for. The
 * language's own words, as the engine finds them, win.
 */
export function contentSmartRules(texts: ContentTexts, rules: PublicSmartRule[], language: string): PublicSmartRule[] {
  if (texts === NO_CONTENT_TEXTS) return rules;
  const base = language.toLowerCase().split('-')[0];
  return rules.map((rule) => {
    const { locales, default_locale } = rule.content_config;
    const own = locales[base];
    // What the engine would say without it (smartEngine.ts contentForLocale).
    const words = { ...(own ?? locales[default_locale] ?? Object.values(locales)[0]) };
    let translated = false;
    for (const [key, field, format] of RULE_FIELDS) {
      if (own?.[key]) continue;
      const original = originalWords(texts, Object.fromEntries(Object.entries(locales).map(([id, l]) => [id, l[key]])), undefined, default_locale);
      const text = texts.find('smart_rule', rule.id, field, original);
      if (!text) continue;
      words[key] = sanitizeSmartText(text, contentTranslationMax(format, SMART_TEXT_MAX[key]));
      translated = true;
    }
    return translated ? { ...rule, content_config: { default_locale: base, locales: { [base]: words } } } : rule;
  });
}

/** The pre-chat's words after a hand-over: this language alone, under the key the widget reads (runtime.js resolveHandoffPrechatSubtitle). */
export function contentHandoffPrechat(texts: ContentTexts, map: Record<string, string>, language: string): Record<string, string> {
  if (texts === NO_CONTENT_TEXTS) return map;
  const key = language.toLowerCase();
  if (map[key]?.trim() || map[key.split('-')[0]]?.trim()) return map;
  const text = texts.find('ai_text', '', 'handoff_prechat', originalWords(texts, map));
  return text ? { [key]: text } : map;
}
