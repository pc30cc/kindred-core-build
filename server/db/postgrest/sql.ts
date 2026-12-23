/**
 * SQL text helpers shared by the planner. Identifiers and literals are quoted
 * here and nowhere else; every request value travels as a bind parameter.
 */

import { wholeJson } from '../../../shared/wholeJson.js';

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
 * A string can hold two things PostgreSQL's text cannot: a NUL, and half of a
 * character outside the BMP. One of them anywhere made the server refuse the
 * whole statement, and the same text comes again on every retry. Both are
 * bound as U+FFFD: the driver's UTF-8 encoding does it for half a character,
 * this for a NUL, and shared/wholeJson.ts for JSON text, whose parser refuses
 * the escapes themselves.
 */
function storableText(value: unknown): unknown {
  if (typeof value === 'string') return value.includes('\u0000') ? value.replaceAll('\u0000', '\ufffd') : value;
  return Array.isArray(value) ? value.map(storableText) : value;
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
    this.values.push(wholeJson(value));
    return `$${this.values.length}`;
  }
}

/** Cast-type names come from the request; allow only what a type name can be. */
export function safeTypeName(t: string): string {
  const trimmed = t.trim();
  if (!/^[A-Za-z_][A-Za-z0-9_ ]*(\[\])?$/.test(trimmed)) throw new Error(`invalid cast type: ${t}`);
  return trimmed;
}
