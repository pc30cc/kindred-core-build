/**
 * The provider cards save field by field while the rest of the form stays
 * open. The answer to one save fills the form without touching a text that is
 * still being typed: a field takes the answer only when it holds what was
 * sent, or what was already saved. After a refusal the stored values are the
 * answer: the refused text goes, one still being typed stays.
 */
type Fields = Record<string, unknown>;

export function keepTypedFields<T extends object>(
  answer: T,
  current: T,
  saved: T | null | undefined,
  patch: object | undefined,
  keys: readonly (keyof T & string)[],
): T {
  const next = { ...answer };
  const sent = (patch ?? {}) as Fields;
  for (const key of keys) {
    const typed = (current[key] as string | null) ?? '';
    const known = key in sent ? sent[key] : saved?.[key];
    if (typed.trim() !== ((known as string | null | undefined) ?? '')) next[key] = current[key];
  }
  return next;
}
