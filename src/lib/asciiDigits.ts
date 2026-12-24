/** Persian and Arabic-Indic digits → ASCII: what a code or number field reads before it drops the rest. */
export function toAsciiDigits(value: string): string {
  return value
    .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660));
}

/**
 * A decimal field (a multiplier, a price) as the API reads it: Latin digits,
 * a point for the Persian decimal separator, no spaces or thousands marks. A
 * comma stays as typed, so what could mean either is refused, not guessed.
 */
export function decimalText(typed: string): string {
  return toAsciiDigits(typed).replace(/[\s\u066C]/g, '').replace(/\u066B/g, '.');
}
