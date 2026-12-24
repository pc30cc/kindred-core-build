/** The fields of `draft` that differ from the values it started from: what a save sends. */
export function changedFields<T extends object>(draft: Partial<T>, saved: Partial<T>): Partial<T> {
  return Object.fromEntries(
    Object.entries(draft).filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(saved[key as keyof T])),
  ) as Partial<T>;
}
