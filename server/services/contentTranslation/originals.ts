/**
 * The original of a text that its own screen keeps per language
 * (docs/visitor-widget/P2D.md §6): the words in the workspace's language, else
 * in the screen's default one, else the first there are. The words in any
 * other language are the owner's own and win for it.
 *
 * Whoever serves such a text hands contentTexts the SAME original, so that a
 * text that must not outlive it (the call widget's consent sentence) is
 * compared with the one it was translated from.
 */
import { VISITOR_LANGUAGE_IDS } from '../../../shared/visitorLanguages.js';

export interface MapOriginal {
  source: string;
  /** The language the original is in; undefined = not known. */
  sourceLanguage?: string;
  own: Record<string, string>;
}

const written = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '';

/** Null when no language has a word. `legacy`: one text for every language, from before the map. */
export function originalOf(map: unknown, languages: ReadonlyArray<string | null | undefined>, legacy?: unknown): MapOriginal | null {
  const words = map && typeof map === 'object' && !Array.isArray(map)
    ? Object.entries(map as Record<string, unknown>).filter((e): e is [string, string] => written(e[1]))
    : [];
  const wanted = languages.map((language) => words.find(([key]) => key === language)).find(Boolean);
  const [language, source] = wanted ?? (written(legacy) ? [undefined, legacy] : words[0] ?? [undefined, undefined]);
  if (source === undefined) return null;
  return {
    source,
    ...(language ? { sourceLanguage: language } : {}),
    own: Object.fromEntries(words.filter(([key]) => key !== language)),
  };
}

/** The widget looks some texts up by the tag before its `-` too: `pt` words are then the owner's for `pt-BR`. */
export function wordsByBase(own: Readonly<Record<string, string>>): Record<string, string> {
  const all = { ...own };
  for (const id of VISITOR_LANGUAGE_IDS) {
    const base = own[id.split('-')[0]];
    if (base && !all[id]) all[id] = base;
  }
  return all;
}
