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

type CountedAnswer = { data: unknown; count: number | null; error: { code?: string } | null };

/**
 * One page of a counted list (`select(…, { count: 'exact' })`, filters and
 * order set, no range yet). A page past the last row is empty and still tells
 * how many rows the list has, so a person whose last page went away is shown
 * the way back.
 */
export async function readCountedPage<R extends CountedAnswer>(
  query: { range(from: number, to: number): PromiseLike<R> },
  offset: number,
  limit: number,
): Promise<R> {
  const page = await query.range(offset, offset + limit - 1);
  if (!isPastLastRow(page.error)) return page;
  const first = await query.range(0, 0);
  return first.error ? first : { ...first, data: [] as R['data'] };
}
