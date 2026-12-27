/**
 * The words of an automatic message (a message trigger's, a workflow step's)
 * for one visitor, in the order every text of the workspace is read in
 * (docs/visitor-widget/P2D.md §6): the owner's own for their language, else
 * the translation they published, else what they wrote.
 *
 * In English, Persian and Turkish what they wrote keeps the rule it had: in
 * another script it is not sent (platformRegion.ts textMatchesLocale); in
 * every other language, not in a script its readers do not use. The
 * run then says `language_mismatch`, and the Activity page shows it.
 */
import type { ServerConfig } from '../../../config.js';
import { suggestedLanguage } from '../../../../shared/answerLanguage.js';
import { certainLanguage } from '../../../../shared/translationLanguage.js';
import { resolveVisitorLanguage, visitorLanguage } from '../../../../shared/visitorLanguages.js';
import { wordsByBase, type MapOriginal } from '../../contentTranslation/originals.js';
import type { ContentTexts } from '../../contentTranslation/resolve.js';
import { textMatchesLocale } from '../../platformRegion.js';
import { beyondRules } from '../ownerText.js';
import type { AiAgentRuntimeConfig } from '../runtimeConfig.js';
import type { RuntimeEvaluationContext } from './types.js';
import { workflowTexts } from './workflowSteps.js';

type Visitor = Pick<RuntimeEvaluationContext, 'responseLanguage' | 'texts' | 'languageRead'>;

/** Where the translations of a message are, and what they were made from. */
export interface AutomaticText {
  kind: 'ai_trigger' | 'ai_workflow';
  itemId: string;
  field: string;
  original: MapOriginal | null;
}

/** `wrote` is what the runtime picks of the owner's own words for this visitor. */
export function automaticMessage(
  visitor: Visitor, { kind, itemId, field, original }: AutomaticText, wrote: string | null,
): { body: string } | { body: null; reason: 'empty_message' | 'language_mismatch' } {
  if (!wrote) return { body: null, reason: 'empty_message' };
  const own = original && wordsByBase({
    ...original.own, ...(original.sourceLanguage ? { [original.sourceLanguage]: original.source } : {}),
  })[resolveVisitorLanguage(visitor.responseLanguage)];
  const translated = own ? null : visitor.texts?.find(kind, itemId, field, original?.source);
  if (translated) return { body: translated };
  const body = own || wrote;
  return suits(body, visitor) ? { body } : { body: null, reason: 'language_mismatch' };
}

/**
 * Beyond English, Persian and Turkish letters do not say that a text is in the
 * visitor's language ("not Persian" is no German), only that it is not: one in
 * a script their language does not use is held back, as it was before, so that
 * the AI answers them. What they can at least spell out is sent, as every
 * other text without a translation is; Persian to an Arab is not, nor Arabic
 * to a reader of Urdu.
 */
function suits(text: string, visitor: Visitor): boolean {
  if (beyondRules(visitor.responseLanguage)) return !inAnotherScript(text, visitor.responseLanguage);
  return textMatchesLocale(text, visitor.responseLanguage)
    && !(visitor.languageRead && visitor.responseLanguage === 'fa' && otherThanPersian(text));
}

/** Latin letters everybody meets every day; these a reader of another language does not know. */
const SCRIPTS: ReadonlyArray<readonly [RegExp, readonly string[]]> = [
  [/\p{Script=Arabic}/gu, ['Arab']], [/\p{Script=Hebrew}/gu, ['Hebr']], [/\p{Script=Cyrillic}/gu, ['Cyrl']],
  [/\p{Script=Devanagari}/gu, ['Deva']], [/\p{Script=Han}/gu, ['Hans', 'Jpan', 'Kore']],
  [/[\p{Script=Hiragana}\p{Script=Katakana}]/gu, ['Jpan']], [/\p{Script=Hangul}/gu, ['Kore']],
];

/** Whether most of its letters are of a script the language does not use, or, in Arabic letters, it is plainly another language's. */
function inAnotherScript(text: string, language: string): boolean {
  const reader = visitorLanguage(resolveVisitorLanguage(language));
  if (!reader) return false;
  const strange = SCRIPTS.reduce((n, [letters, of]) => n + (of.includes(reader.script) ? 0 : (text.match(letters) ?? []).length), 0);
  if (strange * 2 > (text.match(/\p{L}/gu) ?? []).length) return true;
  if (reader.script !== 'Arab' || !/\p{Script=Arabic}/u.test(text)) return false;
  const read = certainLanguage(text) ?? suggestedLanguage(text, { language: 'fa', confidence: 1, other: false }, null);
  // Persian's ی and ک are Urdu's too, and stand in Arabic typed on another keyboard: only what is certain.
  return !!read && read !== reader.id && (read !== 'fa' || certainLanguage(text) === 'fa' || (reader.id === 'ar' && /[پچژگ]/u.test(text)));
}

/** Persian's own letters, the ی and ک of its keyboard, or one of its small words typed with an Arabic one: a Persian text has one of them. */
const PERSIAN = /[پچژگکی]|(?:^|[^\p{L}])(?:است|هست(?:يم|يد|ند)?|اين|آن|براي|ن?مي|را|از|با|تا|در|كه|شما)(?!\p{L})/u;

/** Arabic or Urdu by a sign of its own. */
function otherThanPersian(text: string): boolean {
  if (certainLanguage(text) === 'ur') return true;
  return !PERSIAN.test(text) && suggestedLanguage(text, { language: 'fa', confidence: 1, other: false }, null) === 'ar';
}

/** The published texts of the turn's language, read only where an automation has something to say. Never throws. */
export async function automationTexts(
  config: ServerConfig, workspaceId: string, runtime: AiAgentRuntimeConfig | null, language: string,
): Promise<ContentTexts | undefined> {
  const says = runtime?.messageTriggers?.some((t) => t.enabled && t.action_type === 'send_message')
    || runtime?.workflows?.some((w) => w.enabled && w.status === 'active' && workflowTexts(w.steps_json).length > 0);
  if (!says) return undefined;
  try {
    // Read only here: an ordinary turn has nothing to do with content translation.
    const { contentTextsFor } = await import('../../contentTranslation/resolve.js');
    return await contentTextsFor(config, workspaceId, language);
  } catch (err) {
    console.warn('[ai-agent] automation translations unreadable:', err instanceof Error ? err.message : String(err));
    return undefined;
  }
}
