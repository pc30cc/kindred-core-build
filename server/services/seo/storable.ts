/**
 * The same value without what the database takes in no text: a NUL, and half
 * of a character (an emoji cut at a length limit). A site's text may hold
 * either, and must not keep its page, or the whole crawl, from being stored.
 */
export function storable<T>(value: T): T {
  if (typeof value === 'string') return value.split('\u0000').join('').replace(/\p{Surrogate}/gu, '') as T;
  if (Array.isArray(value)) return value.map(storable) as T;
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, storable(item)])) as T;
  }
  return value;
}
