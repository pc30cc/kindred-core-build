/**
 * BRAND RADAR — name-mention detection over free text (AI answers, search
 * queries). Pure, dependency-free string matching for WHOLE names: "Loop" is
 * not in "Cloopik", nor اسنپ in اسنپ‌فود, though Persian writes the compound
 * with a half space (ZWNJ) that is no word end.
 */

const ARABIC_SCRIPT = /\p{Script=Arabic}/u;
const SPACED_SCRIPT = /[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{N}]/u;
const HALF_SPACE = '\\u200c';

/** What would carry the word on beyond a name's first or last letter, or null for no such rule. */
function wordCharsBeside(letter: string): string | null {
  if (ARABIC_SCRIPT.test(letter)) return '[\\p{Script=Arabic}\\p{N}]';
  // Persian endings are joined to a Latin name ("Samsungها"): they end no other word.
  if (SPACED_SCRIPT.test(letter)) return '[\\p{Script=Latin}\\p{Script=Greek}\\p{Script=Cyrillic}\\p{N}_]';
  // A symbol, or a script written without spaces between words.
  return null;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** One spelling: the Arabic ي and ك typed for ی and ک, and the Turkish İ and ı, which no case rule pairs with i and I. */
function fold(text: string): string {
  return text.normalize('NFC').replace(/[يى]/g, 'ی').replace(/ك/g, 'ک').replace(/[İı]/g, 'i');
}

/** Finds a name in texts: the index of its first mention, or -1. */
export function nameFinder(name: string): (text: string) => number {
  const parts = fold(name).split(/[\s\u200c]+/).filter(Boolean);
  if (parts.length === 0) return () => -1;

  // "دیجی کالا" is also written with a half space, or joined.
  let pattern = escapeRegExp(parts[0]);
  for (let i = 1; i < parts.length; i += 1) {
    const joins = ARABIC_SCRIPT.test(parts[i - 1].slice(-1)) && ARABIC_SCRIPT.test(parts[i][0]);
    pattern += `[\\s${HALF_SPACE}]${joins ? '*' : '+'}${escapeRegExp(parts[i])}`;
  }
  const before = wordCharsBeside(parts[0][0]);
  const last = parts[parts.length - 1].slice(-1);
  const after = wordCharsBeside(last);
  if (before) pattern = `(?<!${before}${ARABIC_SCRIPT.test(parts[0][0]) ? `${HALF_SPACE}*` : ''})${pattern}`;
  // The ی that joins the next word ("دیجی‌کالای ایران", "کافه‌ی ما") is no part of another name.
  if (/[او]/.test(last)) pattern += `(?:${HALF_SPACE}?ی)?`;
  if (last === 'ه') pattern += `(?:${HALF_SPACE}ی)?`;
  // Nor is the plural ("آیفون‌های نو").
  if (ARABIC_SCRIPT.test(last)) pattern += `(?:${HALF_SPACE}ها(?:یی?)?)?`;
  if (after) pattern += `(?!${ARABIC_SCRIPT.test(last) ? `${HALF_SPACE}*` : ''}${after})`;

  const re = new RegExp(pattern, 'iu');
  return (text) => re.exec(fold(text))?.index ?? -1;
}

function firstIndexOf(text: string, name: string): number {
  return nameFinder(name)(text);
}

export function textMentionsName(text: string, name: string): boolean {
  return firstIndexOf(text, name) !== -1;
}

/**
 * Ordinal position (1-based) at which `brandName` is first mentioned among
 * itself and `competitorNames`, ranked by first-occurrence index in `text`.
 * Returns null when the brand isn't mentioned at all.
 */
export function computeMentionPosition(text: string, brandName: string, competitorNames: string[]): number | null {
  const entries = [brandName, ...competitorNames]
    .map((name) => ({ name, index: firstIndexOf(text, name) }))
    .filter((e) => e.index !== -1)
    .sort((a, b) => a.index - b.index);
  const rank = entries.findIndex((e) => e.name === brandName);
  return rank === -1 ? null : rank + 1;
}

export function mentionedCompetitors(text: string, competitorNames: string[]): string[] {
  return competitorNames.filter((name) => textMentionsName(text, name));
}
