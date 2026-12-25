/**
 * An ILIKE pattern that matches exactly this text, whatever its case: `\`,
 * `%` and `_` stand for themselves. The data layer reads `*` as `%` with no
 * way to escape it, so a `*` (allowed in an address, never seen) becomes
 * "any one character".
 */
export function ilikeExact(value: string): string {
  return likeLiteral(value).replace(/\*/g, '_');
}

/** Typed text inside a LIKE pattern: `\`, `%` and `_` stand for themselves. */
export function likeLiteral(value: string): string {
  return value.replace(/[\\%_]/g, (c) => `\\${c}`);
}
