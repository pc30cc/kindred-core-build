/**
 * An in-memory stand-in for the service client (the PostgREST-style chain the
 * server code calls), for the late features' tests: the closed line, the
 * rating, the transcript by email, reactions, the queue and the away thread.
 * Enough of the chain for those services and the widget routes around them:
 * select (with a head count), eq / neq / in / gte / lte / is (eq and is also
 * on a jsonb text field, `payload->>key`) / contains /
 * not(…, 'is', null) / filter('col->>key', 'eq', v) filters, order, limit,
 * range, single / maybeSingle, insert (… select().single()), update (through
 * `db.beforeUpdate`, a trigger's stand-in), upsert, delete (… select()) and
 * rpc (answered by `db.rpc`). `or('a.eq.x,b.in.(y,z)')` is ignored unless
 * `db.honourOr` is set; then its `eq`, `neq`, `in` and `is.null` terms filter,
 * on a column or a `col->>key` jsonb field (several `.or()` all apply).
 *
 * `missing` tables answer 42P01 (a database before migration 276), `failing`
 * ones a plain error, a write naming one of `missingColumns` 42703 (a
 * database before the column's migration); `conversation_ratings.closed_message_id` and a
 * reaction's (message_id, actor_type, actor_id, emoji) are unique (23505), as
 * in 276, and so are a channel event's (integration_id, external_event_id),
 * the channel inbound idempotency gate, and a message's client_message_id in
 * its conversation (070). A jsonb column is compared with JSON text; an object
 * given to eq() answers 22P02, as "[object Object]" does.
 */
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

export type Row = Record<string, unknown>;

export interface FakeServiceDb {
  tables: Record<string, Row[]>;
  missing: Set<string>;
  failing: Set<string>;
  inserts: Array<{ table: string; row: Row }>;
  reads: string[];
  /** The clock rows are stamped with (ISO). */
  now: () => string;
  /** Runs before each inserted row is checked and stored (a racing writer). */
  beforeInsert?: (table: string, row: Row) => void;
  /** Runs before each matching row is updated (a BEFORE UPDATE trigger): the patch to apply, or none for the asked one. */
  beforeUpdate?: (table: string, row: Row, patch: Row) => Row | void;
  /** Answers `rpc(fn, args)`; none: `{ data: null, error: null }`. */
  rpc?: (fn: string, args: Record<string, unknown>) => { data: unknown; error: unknown };
  /** Every rpc call, in order. */
  rpcs: Array<{ fn: string; args: Record<string, unknown> }>;
  /** Rows a delete removed, per table. */
  deletes: Array<{ table: string; row: Row }>;
  /** `.or()` filters (any of its terms), instead of being ignored. */
  honourOr?: boolean;
  /** Inserts into a table that answer this error, its reads and other writes going on. */
  failInserts?: Record<string, { code: string; message: string }>;
  /** Inserts into a table that are stored and whose answer is lost: this error is what the caller gets. */
  loseInserts?: Record<string, { code?: string; message: string }>;
  /** Updates of a table that fail before one goes through. */
  failUpdates?: Record<string, number>;
  /** Columns a table does not have yet (a database before their migration): a write naming one answers 42703. */
  missingColumns?: Record<string, string[]>;
}

/** One `.or()` string as a row test: a row matches when any term does. */
function orFilter(expr: string): (r: Row) => boolean {
  const terms: Array<(r: Row) => boolean> = [];
  for (const m of expr.matchAll(/(\w+(?:->>\w+)?)\.(eq|neq|is|in)\.(\([^)]*\)|[^,]*)/g)) {
    const [, col, op, raw] = m;
    // `col->>key`: a jsonb text field, NULL when absent (as in SQL, where
    // NULL equals nothing and differs from nothing).
    const path = /^(\w+)->>(\w+)$/.exec(col);
    if (path) {
      const at = (r: Row) => {
        const doc = r[path[1]];
        const v = doc && typeof doc === 'object' ? (doc as Row)[path[2]] : undefined;
        return v === undefined || v === null ? null : String(v);
      };
      if (op === 'is') terms.push((r) => at(r) === null);
      else if (op === 'in') {
        const vals = raw.replace(/^\(|\)$/g, '').split(',').filter(Boolean);
        terms.push((r) => at(r) !== null && vals.includes(at(r) as string));
      } else if (op === 'eq') terms.push((r) => at(r) !== null && at(r) === raw);
      else terms.push((r) => at(r) !== null && at(r) !== raw);
      continue;
    }
    if (op === 'in') {
      const vals = raw.replace(/^\(|\)$/g, '').split(',').filter(Boolean);
      terms.push((r) => vals.includes(String(r[col])));
    } else if (op === 'is') terms.push((r) => (r[col] ?? null) === null);
    else if (op === 'eq') terms.push((r) => String(r[col]) === raw);
    else terms.push((r) => String(r[col]) !== raw);
  }
  return (r) => terms.some((t) => t(r));
}

/** Unique keys (each a list of columns, NULLs equal as in 276's NULLS NOT DISTINCT). */
const UNIQUE: Record<string, string[][]> = {
  conversation_ratings: [['closed_message_id']],
  conversation_message_reactions: [['message_id', 'actor_type', 'actor_id', 'emoji']],
  channel_inbound_events: [['integration_id', 'external_event_id']],
};

export function createFakeServiceDb(): FakeServiceDb {
  return {
    tables: {}, missing: new Set(), failing: new Set(), inserts: [], reads: [], rpcs: [], deletes: [],
    now: () => new Date().toISOString(),
  };
}

function contains(value: unknown, subset: Record<string, unknown>): boolean {
  if (!value || typeof value !== 'object') return false;
  return Object.entries(subset).every(([k, v]) => (value as Row)[k] === v);
}

function missingError(table: string) {
  return { code: '42P01', message: `relation "public.${table}" does not exist`, details: null };
}

export function fakeServiceClient(db: FakeServiceDb) {
  function builder(table: string) {
    const filters: Array<(r: Row) => boolean> = [];
    /** Successive `.order()` calls: the first decides, the next ones break its ties. */
    const sorts: Array<{ col: string; asc: boolean }> = [];
    let max = Infinity;
    let skip = 0;
    let head = false;
    let counting = false;
    let mode: 'select' | 'insert' | 'update' | 'upsert' | 'delete' = 'select';
    let payload: Row[] = [];
    let patch: Row = {};
    let returning = false;
    /** A value the database cannot read as the column's type. */
    let unreadable = false;
    /** `alias:col->>key` projections of the select (every column is returned too). */
    let aliases: Array<[string, string, string]> = [];

    const error = () => (db.missing.has(table) ? missingError(table)
      : db.failing.has(table) ? { code: 'XX000', message: `${table} unavailable`, details: null } : null);
    const matching = () => {
      let rows = (db.tables[table] || []).filter((r) => filters.every((f) => f(r)));
      if (sorts.length) {
        rows = rows.slice().sort((a, b) => {
          for (const { col, asc } of sorts) {
            const d = String(a[col]) < String(b[col]) ? -1 : String(a[col]) > String(b[col]) ? 1 : 0;
            if (d) return d * (asc ? 1 : -1);
          }
          return 0;
        });
      }
      return rows.slice(skip, skip + max);
    };

    function run(): { data: unknown; error: unknown; count?: number | null } {
      const err = error() ?? (unreadable ? { code: '22P02', message: 'invalid input syntax for type json', details: null } : null);
      if (err) return { data: null, error: err, count: null };
      if (mode !== 'select' && mode !== 'delete') {
        const absent = (db.missingColumns?.[table] || []).find((col) =>
          (mode === 'update' ? [patch] : payload).some((r) => Object.prototype.hasOwnProperty.call(r, col)));
        if (absent) {
          return { data: null, error: { code: '42703', message: `column "${absent}" of relation "${table}" does not exist`, details: null }, count: null };
        }
      }
      if (mode === 'select') {
        db.reads.push(table);
        if (head) return { data: null, error: null, count: matching().length };
        const rows = matching();
        const project = (r: Row): Row => {
          const out: Row = { ...r };
          for (const [alias, col, key] of aliases) {
            const doc = r[col];
            const v = doc && typeof doc === 'object' ? (doc as Row)[key] : undefined;
            out[alias] = v === undefined || v === null ? null : String(v);
          }
          return out;
        };
        return { data: rows.map(project), error: null, count: counting ? rows.length : null };
      }
      if (mode === 'insert' && db.failInserts?.[table]) return { data: null, error: { details: null, ...db.failInserts[table] }, count: null };
      if (mode === 'insert' || mode === 'upsert') {
        const list = (db.tables[table] ||= []);
        const out: Row[] = [];
        for (const raw of payload) {
          db.beforeInsert?.(table, raw);
          for (const cols of UNIQUE[table] || []) {
            if (list.some((r) => cols.every((col) => (r[col] ?? null) === (raw[col] ?? null)))) {
              return {
                data: null,
                error: { code: '23505', message: `duplicate key value violates unique constraint "${table}_${cols.join('_')}"`, details: null },
              };
            }
          }
          // idx_conversation_messages_client_message_id (migration 070).
          const clientMessageId = table === 'conversation_messages' ? (raw.metadata as Row | null | undefined)?.client_message_id : null;
          if (clientMessageId && list.some((r) => r.conversation_id === raw.conversation_id
            && (r.metadata as Row | null | undefined)?.client_message_id === clientMessageId)) {
            return {
              data: null,
              error: { code: '23505', message: 'duplicate key value violates unique constraint "idx_conversation_messages_client_message_id"', details: null },
            };
          }
          const row: Row = { id: randomUUID(), created_at: db.now(), ...raw };
          list.push(row);
          db.inserts.push({ table, row });
          out.push({ ...row });
        }
        const lost = mode === 'insert' ? db.loseInserts?.[table] : undefined;
        if (lost) return { data: null, error: { details: null, ...lost } };
        return { data: returning ? out : null, error: null };
      }
      const rows = matching();
      if (mode === 'delete') {
        const gone = new Set(rows);
        db.tables[table] = (db.tables[table] || []).filter((r) => !gone.has(r));
        for (const row of rows) db.deletes.push({ table, row });
        return { data: returning ? rows.map((r) => ({ ...r })) : null, error: null };
      }
      if (db.failUpdates?.[table]) {
        db.failUpdates[table] -= 1;
        return { data: null, error: { code: 'XX000', message: `${table} unavailable`, details: null } };
      }
      for (const r of rows) Object.assign(r, db.beforeUpdate?.(table, r, patch) ?? patch);
      return { data: returning ? rows.map((r) => ({ ...r })) : null, error: null };
    }

    const b: Record<string, unknown> = {
      select: (cols?: string, opts?: { count?: string; head?: boolean }) => {
        if (mode !== 'select') returning = true;
        aliases = String(cols || '').split(',').map((c) => /^\s*(\w+):(\w+)->>(\w+)\s*$/.exec(c))
          .filter((m): m is RegExpExecArray => !!m).map((m) => [m[1], m[2], m[3]]);
        if (opts?.head) head = true;
        if (opts?.count) counting = true;
        return b;
      },
      eq: (c: string, v: unknown) => {
        const [col, key] = c.split('->>');
        if (v && typeof v === 'object' && !Array.isArray(v)) unreadable = true;
        filters.push((r) => {
          const found = key ? (r[col] as Row | null)?.[key] : r[col];
          if (found && typeof found === 'object' && typeof v === 'string') return isDeepStrictEqual(found, JSON.parse(v));
          return found === v;
        });
        return b;
      },
      neq: (c: string, v: unknown) => { filters.push((r) => r[c] !== v); return b; },
      in: (c: string, vs: unknown[]) => {
        const [col, key] = c.split('->>');
        filters.push((r) => vs.includes(key ? (r[col] as Row | null)?.[key] : r[c]));
        return b;
      },
      gt: (c: string, v: unknown) => { filters.push((r) => String(r[c]) > String(v)); return b; },
      gte: (c: string, v: unknown) => { filters.push((r) => String(r[c]) >= String(v)); return b; },
      lte: (c: string, v: unknown) => { filters.push((r) => String(r[c]) <= String(v)); return b; },
      is: (c: string, v: unknown) => {
        const [col, key] = c.split('->>');
        filters.push((r) => ((key ? (r[col] as Row | null)?.[key] : r[col]) ?? null) === v);
        return b;
      },
      contains: (c: string, v: Record<string, unknown>) => { filters.push((r) => contains(r[c], v)); return b; },
      // Only `not(col, 'is', null)` filters; any other form is ignored, as before.
      not: (c?: string, op?: string, v?: unknown) => {
        if (c && op === 'is' && v === null) filters.push((r) => (r[c] ?? null) !== null);
        return b;
      },
      // `filter('metadata->>key', 'eq', v)`: a jsonb text field.
      filter: (c: string, op: string, v: unknown) => {
        const m = /^(\w+)->>(\w+)$/.exec(c);
        if (m && op === 'eq') {
          filters.push((r) => {
            const doc = r[m[1]];
            const field = doc && typeof doc === 'object' ? (doc as Row)[m[2]] : undefined;
            return field !== undefined && field !== null && String(field) === String(v);
          });
        }
        return b;
      },
      or: (expr: string) => { if (db.honourOr) filters.push(orFilter(String(expr || ''))); return b; },
      order: (col: string, opts?: { ascending?: boolean }) => { sorts.push({ col, asc: opts?.ascending !== false }); return b; },
      limit: (n: number) => { max = n; return b; },
      range: (from: number, to: number) => { skip = from; max = to - from + 1; return b; },
      insert: (rows: Row | Row[]) => { mode = 'insert'; payload = Array.isArray(rows) ? rows : [rows]; return b; },
      upsert: (rows: Row | Row[]) => { mode = 'upsert'; payload = Array.isArray(rows) ? rows : [rows]; return b; },
      update: (p: Row) => { mode = 'update'; patch = p; return b; },
      delete: () => { mode = 'delete'; return b; },
      maybeSingle: async () => {
        const r = run();
        return { data: Array.isArray(r.data) ? (r.data[0] ?? null) : r.data, error: r.error };
      },
      single: async () => {
        const r = run();
        const first = Array.isArray(r.data) ? r.data[0] : r.data;
        return first || r.error ? { data: first ?? null, error: r.error } : { data: null, error: { code: 'PGRST116', message: 'no rows' } };
      },
      then: (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) => Promise.resolve().then(run).then(resolve, reject),
    };
    return b;
  }
  return {
    from: (table: string) => builder(table),
    rpc: async (fn: string, args: Record<string, unknown> = {}) => {
      db.rpcs.push({ fn, args });
      return db.rpc ? db.rpc(fn, args) : { data: null, error: null };
    },
  };
}
