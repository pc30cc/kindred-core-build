/**
 * Cutting text to a length without cutting a character in two.
 *
 * `slice` counts UTF-16 units and an emoji is two of them, so a plain cut can
 * leave half an emoji: PostgreSQL refuses it inside JSON, push gateways and
 * the native apps' JSON readers refuse the whole document that carries it,
 * and where it is shown it is a broken character.
 */

/** `at`, or one before it when `at` falls between the two halves of a character. */
export function cutPoint(text: string, at: number): number {
  if (at <= 0 || at >= text.length) return at;
  const before = text.charCodeAt(at - 1);
  const after = text.charCodeAt(at);
  const inside = before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff;
  return inside ? at - 1 : at;
}

/** The start of `text`, at most `max` UTF-16 units of it, whole characters only. */
export function cutText(text: string, max: number): string {
  return text.slice(0, cutPoint(text, max));
}
