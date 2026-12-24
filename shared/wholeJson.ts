/**
 * JSON text its readers accept whatever the strings in it are.
 *
 * JSON.stringify writes a NUL as `\u0000` and half of a character outside the
 * BMP (what cutting an emoji in two leaves) as `\ud8xx` to `\udfxx`; a whole
 * one is written unescaped. PostgreSQL and the AI providers refuse the whole
 * document that carries one. Both are written as U+FFFD here, which is what
 * UTF-8 encoding already makes of half a character: replaced, not removed, so
 * that a value the caller checked cannot become another one.
 */

/** The text escape by escape, so that an escaped backslash followed by the letters "u0000" stays what it is. */
const JSON_ESCAPE = /\\(?:u0000|ud[89a-f][0-9a-f]{2}|.)/g;

export function wholeJson(value: unknown): string {
  const text = JSON.stringify(value);
  if (!/\\u(?:0000|d[89a-f])/.test(text)) return text;
  return text.replace(JSON_ESCAPE, (escape) => (escape.length === 6 ? '\\ufffd' : escape));
}
