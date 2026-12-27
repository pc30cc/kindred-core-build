/**
 * What the owner wrote for the AI to say, in a language beyond English,
 * Persian and Turkish (docs/visitor-widget/P2E.md §5): their own words for
 * that language, else the translation they published (P2D), else null and the
 * caller takes the built-in line of the language (fixedLines.ts). Never their
 * words in another language, and never guessed from the letters: "not Arabic
 * script" says nothing about German.
 *
 * In English, Persian and Turkish the owner's own words keep the rules they
 * had (runtime/templates.ts, engine/helpers.ts ownerFallbackMessage, intro.ts
 * buildIntroBody), and a translation they published for one of them is used
 * too (publishedAiText), whether or not the AI answers in other languages:
 * before a text that carries no language and is judged by its letters, which
 * cannot tell English from Turkish.
 */
import type { ServerConfig } from '../../config.js';
import type { AgentSettings } from './settings.js';
import { originalOf } from '../contentTranslation/originals.js';
import { RULED_LANGUAGES } from '../../../shared/answerLanguage.js';
import { DEFAULT_AI_FALLBACK_MESSAGE } from '../../../shared/systemMessages.js';
import { resolveVisitorLanguage } from '../../../shared/visitorLanguages.js';

export type OwnerAiField = 'intro' | 'handoff' | 'handoff_prechat' | 'fallback';

export type OwnerAiSettings = Pick<AgentSettings, 'workspace_id'> & Partial<Pick<AgentSettings,
  'intro_message' | 'intro_message_localized' | 'handoff_message_localized' | 'handoff_prechat_message_localized' | 'fallback_message'>>;

/** How many of the workspace's Q&A questions the widget offers under the greeting (routes/widget.ts, qna-suggestions). */
export const SUGGESTED_QUESTIONS = 10;

/** A visitor language the AI's hand-written rules and lines do not know. */
export function beyondRules(locale: string | null | undefined): boolean {
  const id = resolveVisitorLanguage(locale);
  return !!id && !RULED_LANGUAGES.includes(id);
}

const written = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value.trim() : null);

/** The owner's words for exactly this language; `pt` words are read for `pt-BR`, as the widget reads them. */
export function ownWords(map: unknown, language: string): string | null {
  const id = resolveVisitorLanguage(language);
  if (!id || !map || typeof map !== 'object') return null;
  const words = map as Record<string, unknown>;
  return written(words[id]) ?? written(words[id.toLowerCase()]) ?? written(words[id.split('-')[0]]);
}

function wordsOf(settings: OwnerAiSettings, field: OwnerAiField): { map: unknown; single: string | null } {
  switch (field) {
    case 'intro': return { map: settings.intro_message_localized, single: written(settings.intro_message) };
    case 'handoff': return { map: settings.handoff_message_localized, single: null };
    case 'handoff_prechat': return { map: settings.handoff_prechat_message_localized, single: null };
    case 'fallback': {
      const line = written(settings.fallback_message);
      // The column's own default is nobody's words.
      return { map: null, single: line === DEFAULT_AI_FALLBACK_MESSAGE ? null : line };
    }
  }
}

/** Never throws; null = the built-in line. */
export async function ownerAiText(
  config: ServerConfig, settings: OwnerAiSettings, field: OwnerAiField, language: string,
): Promise<string | null> {
  const id = resolveVisitorLanguage(language);
  if (!id) return null;
  return ownWords(wordsOf(settings, field).map, id) ?? await publishedAiText(config, settings, field, id);
}

/** Only the translation the owner published; null where they wrote this language themselves. Never throws. */
export async function publishedAiText(
  config: ServerConfig, settings: OwnerAiSettings, field: OwnerAiField, language: string,
): Promise<string | null> {
  const id = resolveVisitorLanguage(language);
  if (!id) return null;
  const { map, single } = wordsOf(settings, field);
  if (ownWords(map, id) || !originalOf(map, [], single)) return null;
  try {
    // Read only here: an ordinary turn has nothing to do with content translation.
    const { contentTextsFor } = await import('../contentTranslation/resolve.js');
    const texts = await contentTextsFor(config, settings.workspace_id, id);
    // Made from the words the editor shows as the original (contentTranslation/kinds/aiAssistant.ts).
    return written(texts.find('ai_text', '', field, originalOf(map, [texts.own], single)?.source));
  } catch (err) {
    console.warn('[ai-agent] owner text translation unreadable:', err instanceof Error ? err.message : String(err));
    return null;
  }
}
