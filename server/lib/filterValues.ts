/**
 * Values written into a raw PostgREST filter string (`.or(...)`,
 * `.filter(column, 'in', ...)`). A value is always double-quoted, with
 * backslash and double quote escaped, so it can only ever be a value: never
 * the end of a list or another condition. `.in()` of the client library is
 * for ids the server made; it does not escape a quote inside a value.
 */
export function quotedFilterValue(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

/** The operand of `in`: `("a","b")`. */
export function filterValueList(values: readonly string[]): string {
  return `(${values.map(quotedFilterValue).join(',')})`;
}
