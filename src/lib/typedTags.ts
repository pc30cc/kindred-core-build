/**
 * The tags in a text a person typed: a comma or a semicolon of any keyboard
 * (Latin or Persian) and a line end stand between two tags and are never part
 * of one. Each tag once, in the order typed.
 */
const BETWEEN_TAGS = /[,\u060C;\u061B\n]/;

export function typedTags(text: string, between: RegExp = BETWEEN_TAGS): string[] {
  return Array.from(new Set(text.split(between).map((tag) => tag.trim()).filter(Boolean)));
}

/**
 * A text being typed, cut at its last mark: the tags that are whole, and what
 * comes after it, which is still being written.
 */
export function wholeTags(text: string): { tags: string[]; rest: string } {
  const parts = text.split(BETWEEN_TAGS);
  const rest = parts.pop() ?? '';
  return { tags: typedTags(parts.join('\n')), rest: parts.length ? rest.trimStart() : rest };
}
