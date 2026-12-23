/**
 * Page numbers and limits arriving in a query string.
 *
 * They are whatever the address says: a word, a negative number, a fraction,
 * a number past any row. The data layer refuses every one of those, so a list
 * reads them through here: what is no number becomes the default, the rest a
 * whole number inside the bounds.
 */

/** No list is read past this row; far beyond any page a person opens. */
export const MAX_OFFSET = 1_000_000_000;
/** The highest page number, so that page times page size stays an offset. */
export const MAX_PAGE = 1_000_000;

export function wholeNumberIn(value: unknown, fallback: number, min: number, max: number): number {
  const given = typeof value === 'string' && value.trim() === '' ? NaN : Number(value ?? NaN);
  const n = Math.trunc(given);
  return Math.min(Math.max(Number.isNaN(n) ? fallback : n, min), max);
}

/**
 * Whether a counted list was asked for a page past its last row: the data
 * layer answers that with an error (PGRST103) and no count. Such a page is an
 * empty one, not a failure.
 */
export function isPastLastRow(error: { code?: string } | null): boolean {
  return error?.code === 'PGRST103';
}
