/**
 * What the AI says without a model, in the visitor's language: Persian,
 * Turkish and English from shared/aiFixedLines.ts, every other visitor
 * language from the `ai` section of its pack. A tag neither knows reads
 * English, as before.
 *
 * Which language that is was decided before (engine/contextStage.ts); no line
 * here widens it.
 */
import { AI_FIXED_LINES, type AiFixedLineKey, type AiFixedLineLocale } from '../../../shared/aiFixedLines.js';
import { VISITOR_LANGUAGE_IDS, isPackLanguage, resolveVisitorLanguage } from '../../../shared/visitorLanguages.js';
import { visitorPackWords } from '../widget/visitorLanguages.js';

const BUILT_IN = Object.keys(AI_FIXED_LINES) as AiFixedLineLocale[];

export function aiFixedLine(key: AiFixedLineKey, locale: string | null | undefined): string {
  const tag = (locale || 'en').toLowerCase();
  const own = BUILT_IN.find((id) => tag.startsWith(id));
  if (own) return AI_FIXED_LINES[own][key];
  const id = resolveVisitorLanguage(tag);
  return (isPackLanguage(id) && visitorPackWords(id, 'ai')?.[key]) || AI_FIXED_LINES.en[key];
}

/** The line in every language there is one: how a stored message is recognised as it. */
export function everyAiFixedLine(key: AiFixedLineKey): string[] {
  return [...new Set(VISITOR_LANGUAGE_IDS.map((id) => aiFixedLine(key, id)))];
}
