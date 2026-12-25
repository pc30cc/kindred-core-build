/**
 * An article's slug from its title, when the writer gave none (the editor's
 * field says it is then made automatically): the title's own words in any
 * alphabet, joined by hyphens. '' when the title has no letter or digit.
 * The panel and the server (server/routes/knowledgeBase.ts, the AI builder)
 * make it here.
 */
const MAX_LENGTH = 80;

/** The longest title an article may have. */
export const KB_TITLE_MAX = 300;

export function kbArticleSlug(title: string): string {
  const words = String(title || '')
    .normalize('NFC')
    .toLowerCase()
    // «İ» in lower case is an i with a dot of its own above it.
    .replace(/\u0307/g, '')
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, '-')
    .replace(/^-/, '');
  // By character: half of a surrogate pair cannot be written in an address.
  return Array.from(words).slice(0, MAX_LENGTH).join('').replace(/-$/, '');
}

/** Whether a slug names anything: an empty one, or hyphens only, does not. */
export function kbSlugHasName(slug: string | null | undefined): boolean {
  return /[\p{L}\p{N}]/u.test(slug || '');
}
