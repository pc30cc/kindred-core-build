/**
 * Whether two provider account ids name the same account.
 *
 * X and Instagram ids are longer than a JavaScript number can hold, and
 * accounts connected before 2026-12-24 have theirs stored rounded by one
 * (…789 kept as …800). Ids that round to the same number are taken as the
 * same account: no two accounts are that close. PURE module.
 */
export function sameAccountId(a: string, b: string): boolean {
  if (!a || !b) return false;
  if (a === b) return true;
  return /^\d+$/.test(a) && /^\d+$/.test(b) && Number(a) > Number.MAX_SAFE_INTEGER && Number(a) === Number(b);
}

/** The id as such an account has it stored, when that is another one; null for ids that were never rounded. */
export function roundedAccountId(id: string): string | null {
  if (!/^\d+$/.test(id) || Number(id) <= Number.MAX_SAFE_INTEGER) return null;
  const rounded = String(Number(id));
  return rounded === id ? null : rounded;
}
