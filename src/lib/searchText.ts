/**
 * How the panel's own searches compare what a person types with what a row
 * holds: the Persian and Arabic keyboards' letters are one letter, digits are
 * digits in any script, and accents, half spaces and doubled spaces do not
 * matter. A phone is found however its prefix is written.
 * (The database folds the help search the same way: kb_search_fold, 280a.)
 */
import { toLatinDigits } from '@/lib/persian-digits';

/** Lower case, no accents, Latin digits, Persian/Arabic letter forms unified: "Türkiye" ≈ "turkiye", "ي" ≈ "ی". */
export function foldForSearch(value: string): string {
  return toLatinDigits(value)
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/ı/g, 'i')
    .replace(/[\u064A\u0649]/g, '\u06CC')
    .replace(/\u0643/g, '\u06A9')
    .replace(/\u06D5/g, '\u0647')
    // Zero-width joiners and direction marks, and the tatweel.
    .replace(/[\u200B-\u200F\u0640]/g, '')
    .replace(/\s+/g, ' ')
    .toLowerCase()
    .trim();
}

/** A text ready to be searched: folded once, for every query after it. */
export interface SearchableText {
  folded: string;
  /** Without its spaces, for a query written with a space or a half space. */
  joined: string;
}

export function searchable(value: string): SearchableText {
  const folded = foldForSearch(value);
  return { folded, joined: folded.replace(/ /g, '') };
}

/** Whether what is typed is in one of the texts; what is empty is in all. */
export function textMatcher(query: string): (text: SearchableText) => boolean {
  const q = searchable(query);
  // «علی پور», «علی‌پور» and «علیپور» are one name, whichever of them is typed or stored.
  return /[\s\u200C]/.test(query.trim())
    ? (text) => text.joined.includes(q.joined)
    : (text) => text.folded.includes(q.folded);
}

/** A phone as its digits, without the zeros a country or a trunk prefix begins with. */
const phoneDigits = (value: string) => value.replace(/\D/g, '').replace(/^0+/, '');
const WITH_COUNTRY = /^\s*(?:\+|00)/;
/** A number this long that has no + is written with its country too (98912…). */
const FULL_NUMBER = 11;

/**
 * Whether what is typed is in this phone: 0912…, +98912…, 0098912… and 912 …
 * are one number. Null when what is typed cannot be a phone.
 */
export function phoneMatcher(query: string): ((phone: string) => boolean) | null {
  const typed = toLatinDigits(query).trim();
  // Only what can be a phone: digits and the marks people write between them.
  const digits = /^[\d\s()+.-]+$/.test(typed) ? phoneDigits(typed) : '';
  if (!digits) return null;
  // Typed with a country (its code is 1 to 3 digits): what a number kept without one begins with.
  const national = WITH_COUNTRY.test(typed) || digits.length >= FULL_NUMBER
    ? [1, 2, 3].map((code) => digits.slice(code)).filter((rest) => rest.length >= 3)
    : [];
  return (phone) => {
    const latin = toLatinDigits(phone);
    const stored = phoneDigits(latin);
    return stored.includes(digits) || (!WITH_COUNTRY.test(latin) && national.some((rest) => stored.startsWith(rest)));
  };
}
