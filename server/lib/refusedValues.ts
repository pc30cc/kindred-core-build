/**
 * Whether the database refused a write for what it says, not for the moment:
 * a value its column cannot hold (SQLSTATE class 22), one past the server's
 * own limits, such as an index entry or a search text that is too long (54),
 * or one missing or not allowed (23502, 23514). The same values are refused on
 * every try, so a queue passes over them; any other failure (the connection, a
 * lock, a missing column) says nothing about the values and is tried again.
 */
export function isRefusedForItsValues(error: unknown): boolean {
  const code = String((error as { code?: unknown } | null | undefined)?.code ?? '');
  return /^(22|54)[0-9A-Z]{3}$/.test(code) || code === '23502' || code === '23514';
}
