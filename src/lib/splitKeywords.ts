/** The keywords of a typed list: one per line, or set apart by a comma or semicolon, Persian ones included. */
export function splitKeywords(text: string): string[] {
  return text.split(/[\n,;،؛]/).map((s) => s.trim()).filter(Boolean);
}
