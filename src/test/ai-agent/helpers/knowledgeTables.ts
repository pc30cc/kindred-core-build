/**
 * In-memory tables behind the query builder the AI Agent's knowledge routes
 * and services use, with the data layer's rule that decides these tests: a
 * read returns at most `maxRows` rows (DATABASE_MAX_ROWS, 1000), an explicit
 * larger `.limit()` included. A counted read that starts past the last row is
 * an error (416). `failOn` makes one table and operation answer an
 * error, as a dropped connection does. A text PostgreSQL cannot store (a NUL,
 * half of a surrogate pair) refuses the write it is in, all its rows.
 */
import { randomUUID } from 'node:crypto';

export type Row = Record<string, unknown>;
type Op = 'select' | 'insert' | 'upsert' | 'update' | 'delete';
type Answer = { data: unknown; error: { message: string } | null; count: number | null };

export class KnowledgeTables {
  readonly rows: Record<string, Row[]>;
  readonly failOn = new Set<`${string}:${Op}`>();
  /** Tables whose reads of a list fail while one row by itself is still read. */
  readonly failReadsOfMany = new Set<string>();

  constructor(rows: Record<string, Row[]> = {}, readonly maxRows = 1000) {
    this.rows = rows;
  }

  table(name: string): Row[] {
    this.rows[name] ??= [];
    return this.rows[name];
  }

  client() {
    return { from: (name: string) => new Query(this, name) };
  }
}

class Query implements PromiseLike<Answer> {
  private op: Op = 'select';
  private readonly filters: Array<(row: Row) => boolean> = [];
  private readonly orders: Array<{ column: string; ascending: boolean }> = [];
  private values: Row[] = [];
  private from = 0;
  private max = Infinity;
  private conflict: string[] = [];
  private counted = false;
  private head = false;

  constructor(private readonly db: KnowledgeTables, private readonly name: string) {}

  select(_columns = '*', options: { count?: string; head?: boolean } = {}) {
    this.counted ||= !!options.count;
    this.head ||= !!options.head;
    return this;
  }
  insert(values: Row | Row[]) { this.op = 'insert'; this.values = [values].flat(); return this; }
  upsert(values: Row | Row[], options: { onConflict: string }) {
    this.op = 'upsert';
    this.values = [values].flat();
    this.conflict = options.onConflict.split(',');
    return this;
  }
  update(values: Row) { this.op = 'update'; this.values = [values]; return this; }
  delete(options: { count?: string } = {}) { this.op = 'delete'; this.counted ||= !!options.count; return this; }

  private where(keep: (row: Row) => boolean) { this.filters.push(keep); return this; }
  eq(column: string, value: unknown) { return this.where((r) => r[column] === value); }
  neq(column: string, value: unknown) { return this.where((r) => r[column] !== value); }
  in(column: string, values: unknown[]) { return this.where((r) => values.includes(r[column])); }
  gt(column: string, value: string) { return this.where((r) => String(r[column]) > value); }
  gte(column: string, value: string) { return this.where((r) => String(r[column]) >= value); }
  lt(column: string, value: string) { return this.where((r) => String(r[column]) < value); }
  is(column: string, value: null) { return this.where((r) => (r[column] ?? null) === value); }
  not(column: string, _operator: 'is', value: null) { return this.where((r) => (r[column] ?? null) !== value); }
  like(column: string, pattern: string) {
    const prefix = pattern.replace(/%$/, '');
    return this.where((r) => String(r[column]).startsWith(prefix));
  }
  /** `column.ilike.pattern` and `column.imatch."pattern"` filters, any of them. */
  or(filter: string) {
    const parts = filter.split(/,(?=\w+\.i(?:like|match)\.)/).map((part) => {
      const [, matched, expression] = part.match(/^(\w+)\.imatch\."([^"\\]*)"$/) ?? [];
      if (matched) return { column: matched, matches: new RegExp(expression, 'is') };
      const [, column, pattern] = part.match(/^(\w+)\.ilike\.([^,()"]*)$/) ?? [];
      if (!column) throw new Error(`not a filter this helper reads: ${part}`);
      const like = pattern.replace(/[.+^$*?{}|[\]\\]/g, '\\$&').replace(/%/g, '.*').replace(/_/g, '.');
      return { column, matches: new RegExp(`^${like}$`, 'is') };
    });
    return this.where((r) => parts.some(({ column, matches }) => matches.test(String(r[column] ?? ''))));
  }
  order(column: string, options: { ascending?: boolean } = {}) {
    this.orders.push({ column, ascending: options.ascending !== false });
    return this;
  }
  limit(n: number) { this.max = n; return this; }
  range(from: number, to: number) { this.from = from; this.max = to - from + 1; return this; }

  private run(): Answer {
    if (this.db.failOn.has(`${this.name}:${this.op}`)) {
      return { data: null, error: { message: 'connection reset' }, count: null };
    }
    const table = this.db.table(this.name);
    // JSON writes both as an escape; an emoji's two halves together stay as they are.
    if (this.values.some((v) => /\\u0000|\\ud[89a-f]/.test(JSON.stringify(v)))) {
      return { data: null, error: { message: 'invalid input syntax for type json' }, count: null };
    }
    if (this.op === 'insert' || this.op === 'upsert') {
      const now = new Date().toISOString();
      const written = this.values.map((v) => {
        const held = this.op === 'upsert' && table.find((row) => this.conflict.every((column) => row[column] === v[column]));
        if (held) return Object.assign(held, v);
        const added: Row = { id: randomUUID(), created_at: now, updated_at: now, ...v };
        table.push(added);
        return added;
      });
      return { data: written, error: null, count: written.length };
    }
    const hits = table.filter((row) => this.filters.every((keep) => keep(row)));
    if (this.op === 'update') for (const row of hits) Object.assign(row, this.values[0]);
    if (this.op === 'delete') this.db.rows[this.name] = table.filter((row) => !hits.includes(row));
    for (const { column, ascending } of [...this.orders].reverse()) {
      // Equal values keep the order the next column gave them.
      hits.sort((a, b) => (String(a[column]) === String(b[column]) ? 0 : (String(a[column]) < String(b[column]) ? -1 : 1) * (ascending ? 1 : -1)));
    }
    if (this.counted && this.from > hits.length) {
      return { data: null, error: { message: 'Requested range not satisfiable' }, count: null };
    }
    return {
      data: this.head ? null : hits.slice(this.from, this.from + Math.min(this.max, this.db.maxRows)).map((row) => ({ ...row })),
      error: null,
      count: this.counted ? hits.length : null,
    };
  }

  private one(required: boolean): Promise<Answer> {
    const answer = this.run();
    const row = (answer.data as Row[] | null)?.[0] ?? null;
    if (!answer.error && !row && required) return Promise.resolve({ ...answer, data: null, error: { message: 'no rows' } });
    return Promise.resolve({ ...answer, data: row });
  }
  single() { return this.one(true); }
  maybeSingle() { return this.one(false); }

  then<A = Answer, B = never>(
    resolve?: ((answer: Answer) => A | PromiseLike<A>) | null,
    reject?: ((reason: unknown) => B | PromiseLike<B>) | null,
  ): PromiseLike<A | B> {
    const answer = this.op === 'select' && this.db.failReadsOfMany.has(this.name)
      ? { data: null, error: { message: 'connection reset' }, count: null }
      : this.run();
    return Promise.resolve(answer).then(resolve, reject);
  }
}
