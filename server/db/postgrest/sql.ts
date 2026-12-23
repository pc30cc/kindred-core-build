/**
 * SQL text helpers shared by the planner. Identifiers and literals are quoted
 * here and nowhere else; every request value travels as a bind parameter.
 */

export function qi(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

/** A string literal for the few places PostgREST inlines one (JSON keys). */
export function ql(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

export function qtable(schema: string, name: string): string {
  return `${qi(schema)}.${qi(name)}`;
}

/**
 * Two things a JavaScript string can hold and PostgreSQL cannot: a NUL, and
 * half of a character outside the BMP (what cutting an emoji in two leaves).
 * One of them anywhere made the server refuse the whole statement, and the
 * same text comes again on every retry. Both are bound as U+FFFD, which is
 * what UTF-8 encoding already makes of half a character. Replaced, not
 * removed, so that a value the caller checked cannot become another one here.
 */
function storableText(value: unknown): unknown {
  if (typeof value === 'string') return value.includes('\u0000') ? value.replaceAll('\u0000', '\ufffd') : value;
  return Array.isArray(value) ? value.map(storableText) : value;
}

/**
 * The same for JSON text, whose parser refuses the escapes themselves. In
 * what JSON.stringify writes, a NUL is `\u0000`, and `\ud8xx` to `\udfxx` is
 * always half a character (a whole one is written unescaped). The pattern
 * takes the text escape by escape, so an escaped backslash followed by the
 * letters "u0000" stays what it is.
 */
const JSON_ESCAPE = /\\(?:u0000|ud[89a-f][0-9a-f]{2}|.)/g;

function storableJson(value: unknown): string {
  const text = JSON.stringify(value);
  if (!/\\u(?:0000|d[89a-f])/.test(text)) return text;
  return text.replace(JSON_ESCAPE, (escape) => (escape.length === 6 ? '\\ufffd' : escape));
}

/** Bind parameters of one statement. `add` and `addJson` return the `$n` placeholder. */
export class Params {
  readonly values: unknown[] = [];

  add(value: unknown): string {
    this.values.push(storableText(value));
    return `$${this.values.length}`;
  }

  /** A value for a `::json` or `::jsonb` cast. */
  addJson(value: unknown): string {
    this.values.push(storableJson(value));
    return `$${this.values.length}`;
  }
}

/** Cast-type names come from the request; allow only what a type name can be. */
export function safeTypeName(t: string): string {
  const trimmed = t.trim();
  if (!/^[A-Za-z_][A-Za-z0-9_ ]*(\[\])?$/.test(trimmed)) throw new Error(`invalid cast type: ${t}`);
  return trimmed;
}
