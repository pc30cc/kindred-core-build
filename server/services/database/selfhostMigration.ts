/**
 * One-click migration of the whole public schema + data to a self-hosted
 * Supabase / PostgreSQL target, and of billing_v2_archive's rows (billing v2's
 * records since migration 268) into the target's archive.
 *
 * Express-only (no edge functions). The source side reuses the SECURITY
 * DEFINER helpers already used by the admin backup path
 * (admin_export_schema_ddl / admin_list_export_tables / admin_export_table_page);
 * the target side is a plain `pg` connection driven by the platform admin.
 */
import { Client } from 'pg';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ARCHIVE_SCHEMA, archiveKey, fetchArchiveTables } from './archiveExport.js';
import { exportTablePages } from './tableExport.js';

export const PAGE_SIZE = 500;
const INSERT_BATCH = 200;

// Supabase-managed roles do not exist on a bare PostgreSQL cluster; the dumped
// GRANT/POLICY statements reference them, so create them first (idempotent).
export const ROLE_BOOTSTRAP = `
DO $bootstrap$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    CREATE ROLE anon NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    CREATE ROLE authenticated NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    CREATE ROLE service_role NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT BYPASSRLS;
  END IF;
END
$bootstrap$;`;

export function isLikelyPostgresUrl(value: string): boolean {
  return /^postgres(ql)?:\/\/[^\s]+$/i.test(value.trim());
}

/**
 * Turns a raw driver/network failure into a stable code the dashboard can
 * translate, plus the original text for the log. Without this the operator
 * just sees things like "getaddrinfo ENOTFOUND" or "timeout expired", which
 * read as a generic "not found" and hide the real cause (most often: the
 * hostname is behind an HTTP proxy/CDN, so port 5432 never answers).
 */
export function describeTargetError(err: unknown): { code: string; detail: string } {
  const e = err as { code?: string; message?: string };
  const detail = e?.message ?? String(err);
  const pgCode = e?.code ?? '';
  if (pgCode === 'ENOTFOUND' || pgCode === 'EAI_AGAIN') return { code: 'target_host_not_found', detail };
  if (pgCode === 'ECONNREFUSED') return { code: 'target_connection_refused', detail };
  if (pgCode === 'ETIMEDOUT' || /timeout expired|timed? ?out/i.test(detail)) {
    return { code: 'target_unreachable', detail };
  }
  if (pgCode === '28P01' || pgCode === '28000') return { code: 'target_auth_failed', detail };
  if (pgCode === '3D000') return { code: 'target_database_missing', detail };
  if (/self[- ]signed|certificate|SSL|TLS/i.test(detail)) return { code: 'target_tls_error', detail };
  return { code: 'target_connect_failed', detail };
}

/** node-postgres's own `ssl=` parameter, as an sslmode. */
const SSL_FLAG: Record<string, string | undefined> = { true: 'require', '1': 'require', 'no-verify': 'no-verify', false: 'disable', '0': 'disable' };

/**
 * The connection strings to try, in order. sslmode means what it means in
 * libpq (server/db/pool.ts does the same for DATABASE_URL): node-postgres
 * reads `require` and `prefer` as verify-full, which refuses the self-signed
 * certificate a self-hosted server usually has. What the string says wins
 * over the client's own options, so it is said in the string.
 */
function targetAttempts(connectionString: string): string[] {
  const at = connectionString.indexOf('?');
  const base = at < 0 ? connectionString : connectionString.slice(0, at);
  const query = at < 0 ? '' : connectionString.slice(at + 1);
  const params = new URLSearchParams(query);
  const rest = query.split('&').filter((p) => p && !/^(ssl|sslmode|uselibpqcompat)=/i.test(p));
  const as = (mode: 'no-verify' | 'disable') => `${base}?${[...rest, `sslmode=${mode}`].join('&')}`;

  const mode = (params.get('sslmode') || SSL_FLAG[params.get('ssl') ?? ''] || 'prefer').toLowerCase();
  if (mode === 'disable') return [as('disable')];
  // A certificate authority of its own asks for a check against it.
  if (!params.has('sslrootcert')) {
    if (mode === 'require' || mode === 'no-verify') return [as('no-verify')];
    if (mode === 'prefer' || mode === 'allow') return [as('no-verify'), as('disable')];
  }
  return [connectionString];
}

async function openTarget(connectionString: string): Promise<Client> {
  const client = new Client({ connectionString, statement_timeout: 300_000, connectionTimeoutMillis: 15_000 });
  await client.connect();
  return client;
}

export async function connectTarget(connectionString: string): Promise<Client> {
  const [first, plain] = targetAttempts(connectionString.trim());
  try {
    return await openTarget(first);
  } catch (err) {
    // Only a TLS negotiation problem is worth a second, plaintext attempt —
    // retrying an unreachable host just doubles the wait before the error.
    if (!plain || describeTargetError(err).code !== 'target_tls_error') throw err;
    return openTarget(plain);
  }
}

export async function inspectTarget(connectionString: string) {
  const client = await connectTarget(connectionString);
  try {
    const version = await client.query<{ version: string }>('select version()');
    const tables = await client.query<{ count: string }>(
      `select count(*)::text as count from pg_class c
       join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public' and c.relkind = 'r'`,
    );
    const db = await client.query<{ db: string; usr: string }>(
      'select current_database() as db, current_user as usr',
    );
    return {
      version: version.rows[0]?.version ?? '',
      tableCount: Number(tables.rows[0]?.count ?? 0),
      database: db.rows[0]?.db ?? '',
      user: db.rows[0]?.usr ?? '',
    };
  } finally {
    await client.end().catch(() => undefined);
  }
}

type Emit = (event: Record<string, unknown>) => void;

export interface MigrationOptions {
  connectionString: string;
  includeSchema: boolean;
  truncateTarget: boolean;
}

/**
 * Only columns that can actually be written. Generated (STORED) columns and
 * `GENERATED ALWAYS AS IDENTITY` columns reject an explicit value, and because
 * the whole multi-row INSERT is one statement a single such column silently
 * zeroed out entire tables (conversations, workspace_domains, ...).
 */
async function targetColumnTypes(client: Client, table: string, schema = 'public') {
  const { rows } = await client.query<{
    column_name: string;
    data_type: string;
    is_generated: string;
    identity_generation: string | null;
  }>(
    `select column_name, data_type, is_generated, identity_generation
       from information_schema.columns
      where table_schema = $2 and table_name = $1`,
    [table, schema],
  );
  const map = new Map<string, string>();
  for (const r of rows) {
    if (r.is_generated === 'ALWAYS') continue;
    if (r.identity_generation === 'ALWAYS') continue;
    map.set(r.column_name, r.data_type);
  }
  return map;
}

function encodeValue(value: unknown, dataType: string | undefined): unknown {
  if (value === null || value === undefined) return null;
  const isJson = dataType === 'json' || dataType === 'jsonb';
  if (isJson) return JSON.stringify(value);
  if (Array.isArray(value)) return value;
  if (typeof value === 'object') return JSON.stringify(value);
  return value;
}

const SCHEMA_PAGE = 1000;

/**
 * PostgREST caps a response at `db-max-rows` (1000 by default), so a single
 * rpc() call silently returns only the FIRST 1000 DDL statements — which cut
 * the export off before the trigger / RLS / policy / grant sections at the end
 * of admin_export_schema_ddl. Page explicitly until a short page arrives.
 */
export async function fetchSchemaStatements(sb: SupabaseClient, actorId: string, emit: Emit): Promise<string[]> {
  const all: string[] = [];
  for (let offset = 0; ; offset += SCHEMA_PAGE) {
    const { data, error } = await sb
      .rpc('admin_export_schema_ddl', { _actor_user_id: actorId })
      .range(offset, offset + SCHEMA_PAGE - 1);
    if (error) throw new Error(`schema export failed: ${error.message}`);
    const page = ((data as unknown as (string | { admin_export_schema_ddl: string })[]) ?? []).map((s) =>
      typeof s === 'string' ? s : s.admin_export_schema_ddl,
    );
    all.push(...page);
    emit({ type: 'schemaFetch', statements: all.length });
    if (page.length < SCHEMA_PAGE) break;
    if (offset > 100_000) break;
  }
  // admin_export_schema_ddl skips its own definition (it cannot rewrite itself
  // mid-dump), so the target ended up without it. Append it — and the helper
  // used to read it — explicitly.
  for (const name of ['admin_export_schema_ddl', 'admin_export_function_ddl']) {
    const { data, error } = await sb.rpc('admin_export_function_ddl', {
      _actor_user_id: actorId,
      _name: name,
    });
    if (error) {
      emit({ type: 'warn', message: `function ddl ${name}: ${error.message}` });
      continue;
    }
    const defs = ((data as unknown as (string | { admin_export_function_ddl: string })[]) ?? []).map((s) =>
      typeof s === 'string' ? s : s.admin_export_function_ddl,
    );
    all.push(...defs.filter(Boolean));
  }
  return all;
}

/**
 * Replays DDL until a pass stops making progress. Dependency order can never
 * be perfect (functions calling views, views calling functions, FKs across
 * tables), so the caller runs this again after the rows land — a FK or unique
 * index can only be validated once the referenced data exists.
 */
async function replaySchema(
  target: Client,
  statements: string[],
  passes: number,
  emit: Emit,
  label: string,
): Promise<{ applied: number; pending: string[]; errors: Map<string, string> }> {
  let applied = 0;
  let pending = statements;
  const errors = new Map<string, string>();

  for (let pass = 1; pass <= passes && pending.length > 0; pass += 1) {
    const stillFailing: string[] = [];
    let done = 0;
    for (const stmt of pending) {
      try {
        await target.query(stmt);
        applied += 1;
        errors.delete(stmt);
      } catch (e) {
        stillFailing.push(stmt);
        errors.set(stmt, (e as Error).message);
      }
      done += 1;
      if (done % 100 === 0) {
        emit({ type: 'schemaProgress', applied, failed: stillFailing.length, total: statements.length, pass, label });
      }
    }
    const noProgress = stillFailing.length === pending.length;
    pending = stillFailing;
    if (noProgress) break;
  }

  return { applied, pending, errors };
}

/**
 * A foreign key that cannot be validated (stale orphan rows left on the target
 * from an earlier partial run) would otherwise be missing from the target
 * schema entirely. Re-add it as NOT VALID so the structure matches; new writes
 * are still checked.
 */
function notValidVariant(stmt: string): string | null {
  if (!/FOREIGN KEY/i.test(stmt) || /NOT VALID/i.test(stmt)) return null;
  const idx = stmt.lastIndexOf(';');
  if (idx < 0) return null;
  // `DO $do$ BEGIN ALTER TABLE ... ADD CONSTRAINT ... FOREIGN KEY ...; EXCEPTION ...`
  const marker = '; EXCEPTION';
  const at = stmt.indexOf(marker);
  if (at < 0) return null;
  return `${stmt.slice(0, at)} NOT VALID${stmt.slice(at)}`;
}


export async function runSelfhostMigration(
  sb: SupabaseClient,
  actorId: string,
  options: MigrationOptions,
  emit: Emit,
): Promise<void> {
  const target = await connectTarget(options.connectionString);
  try {
    emit({ type: 'stage', stage: 'connected' });

    await target.query(ROLE_BOOTSTRAP).catch((e) => emit({ type: 'warn', message: `roles: ${e.message}` }));

    let schemaLeftovers: string[] = [];
    if (options.includeSchema) {
      emit({ type: 'stage', stage: 'schema' });
      const statements = await fetchSchemaStatements(sb, actorId, emit);
      const first = await replaySchema(target, statements, 4, emit, 'schema');
      schemaLeftovers = first.pending;
      emit({ type: 'schemaDone', applied: first.applied, failed: first.pending.length, total: statements.length });
    }

    const { data: tableData, error: listError } = await sb.rpc('admin_list_export_tables', {
      _actor_user_id: actorId,
      _scope: 'all',
    });
    if (listError) throw new Error(`table list failed: ${listError.message}`);
    const tables = ((tableData as unknown as (string | { admin_list_export_tables: string })[]) ?? []).map((t) =>
      typeof t === 'string' ? t : t.admin_list_export_tables,
    );
    // billing_v2_archive (migration 268): billing v2's records. Copied into
    // the target's archive, which its migrations (267, 268) create.
    const archived = Object.keys(await fetchArchiveTables(sb, actorId));
    const work: { schema: string; table: string }[] = [
      ...tables.map((table) => ({ schema: 'public', table })),
      ...archived.map((table) => ({ schema: ARCHIVE_SCHEMA, table })),
    ];
    emit({ type: 'tables', total: work.length });

    // Skip FK ordering / trigger side effects while loading rows.
    let replicaMode = true;
    await target.query("set session_replication_role = 'replica'").catch(() => {
      replicaMode = false;
      emit({ type: 'warn', message: 'session_replication_role unavailable — relying on ON CONFLICT ordering' });
    });

    // All at once and before the first row is copied: a table cannot be
    // emptied without the tables that refer to it, so emptying them one by one
    // on the way would take rows that were just copied.
    if (options.truncateTarget) {
      const { rows } = await target.query<{ name: string }>(
        `select format('%I.%I', n.nspname, c.relname) as name
           from pg_class c join pg_namespace n on n.oid = c.relnamespace
          where c.relkind = 'r' and (n.nspname, c.relname) in (select * from unnest($1::text[], $2::text[]))`,
        [work.map((w) => w.schema), work.map((w) => w.table)],
      );
      if (rows.length > 0) await target.query(`truncate table ${rows.map((r) => r.name).join(', ')} cascade`);
    }

    let index = 0;
    let totalRows = 0;
    for (const { schema, table } of work) {
      index += 1;
      const label = schema === 'public' ? table : archiveKey(table);
      const qualified = `"${schema.replace(/"/g, '""')}"."${table.replace(/"/g, '""')}"`;
      emit({ type: 'table', table: label, index, total: work.length });

      const exists = await target.query(
        `select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
         where n.nspname = $2 and c.relkind = 'r' and c.relname = $1`,
        [table, schema],
      );
      if (exists.rowCount === 0) {
        if (schema !== 'public') {
          emit({ type: 'warn', message: `${label}: not on the target (apply its migrations 267 and 268 first) — its rows were not copied` });
        }
        emit({ type: 'tableDone', table: label, rows: 0, skipped: 'missing_on_target' });
        continue;
      }

      const types = await targetColumnTypes(target, table, schema);
      let rowsCopied = 0;

      for await (const page of exportTablePages(sb, actorId, label, PAGE_SIZE)) {
        for (let i = 0; i < page.length; i += INSERT_BATCH) {
          const batch = page.slice(i, i + INSERT_BATCH);
          const columns = Object.keys(batch[0]).filter((c) => types.has(c));
          if (columns.length === 0) break;
          const params: unknown[] = [];
          const tuples = batch.map((row) => {
            const placeholders = columns.map((col) => {
              params.push(encodeValue(row[col], types.get(col)));
              return `$${params.length}`;
            });
            return `(${placeholders.join(',')})`;
          });
          const colList = columns.map((c) => `"${c.replace(/"/g, '""')}"`).join(',');
          const sql = `insert into ${qualified} (${colList}) values ${tuples.join(',')} on conflict do nothing`;
          try {
            await target.query(sql, params);
            rowsCopied += batch.length;
          } catch (e) {
            emit({ type: 'warn', message: `${label}: ${(e as Error).message}` });
          }
        }
      }

      totalRows += rowsCopied;
      emit({ type: 'tableDone', table: label, rows: rowsCopied });
    }

    if (replicaMode) {
      await target.query("set session_replication_role = 'origin'").catch(() => undefined);
    }

    // Second schema pass: unique indexes and foreign keys that could not be
    // created while the referenced rows were still missing.
    if (schemaLeftovers.length > 0) {
      emit({ type: 'stage', stage: 'schemaRepair' });
      const repair = await replaySchema(target, schemaLeftovers, 3, emit, 'repair');
      const stillPending: string[] = [];
      for (const stmt of repair.pending) {
        const relaxed = notValidVariant(stmt);
        if (!relaxed) {
          stillPending.push(stmt);
          continue;
        }
        try {
          await target.query(relaxed);
        } catch {
          stillPending.push(stmt);
        }
      }
      let reported = 0;
      for (const stmt of stillPending) {
        if (reported >= 25) break;
        reported += 1;
        emit({
          type: 'warn',
          message: `schema: ${repair.errors.get(stmt) ?? 'failed'} — ${stmt.slice(0, 160).replace(/\s+/g, ' ')}`,
        });
      }
      emit({ type: 'schemaRepairDone', applied: repair.applied, failed: stillPending.length });
    }


    // Re-align identity/serial sequences with the copied data.
    emit({ type: 'stage', stage: 'sequences' });
    await target
      .query(`
        DO $seq$
        DECLARE r record;
        BEGIN
          FOR r IN
            SELECT quote_ident(n.nspname) || '.' || quote_ident(c.relname) AS seq,
                   pg_get_serial_sequence(quote_ident(tn.nspname) || '.' || quote_ident(t.relname), a.attname) AS owned,
                   quote_ident(tn.nspname) || '.' || quote_ident(t.relname) AS tbl,
                   quote_ident(a.attname) AS col
            FROM pg_class c
            JOIN pg_namespace n ON n.oid = c.relnamespace
            JOIN pg_depend d ON d.objid = c.oid AND d.deptype IN ('a','i')
            JOIN pg_class t ON t.oid = d.refobjid
            JOIN pg_namespace tn ON tn.oid = t.relnamespace
            JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = d.refobjsubid
            WHERE c.relkind = 'S' AND n.nspname IN ('public', 'billing_v2_archive')
          LOOP
            BEGIN
              EXECUTE format('SELECT setval(%L, COALESCE((SELECT MAX(%s) FROM %s), 0) + 1, false)', r.seq, r.col, r.tbl);
            EXCEPTION WHEN others THEN NULL;
            END;
          END LOOP;
        END
        $seq$;`)
      .catch((e) => emit({ type: 'warn', message: `sequences: ${e.message}` }));

    emit({ type: 'done', tables: work.length, rows: totalRows });
  } finally {
    await target.end().catch(() => undefined);
  }
}
