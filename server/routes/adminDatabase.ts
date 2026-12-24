/**
 * Platform-admin database maintenance: JSON backup / restore / purge, and the
 * real database backups of the Backup tab (pg_dump, see
 * server/services/backup/databaseBackup.ts) under /backups.
 *
 * Mounted under adminRouter (server/routes/admin.ts), which already gates
 * every route behind `requirePlatformAdmin`. All heavy lifting happens in
 * SECURITY DEFINER SQL functions added by
 * database/migrations/110_admin_data_reset.sql, which re-check the actor's
 * admin role explicitly (service_role has no auth.uid()).
 *
 * No edge functions — this is Express-only, per project architecture rules.
 */
import { json, Router, type Request, type Response } from 'express';
import { z } from 'zod';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { ServerConfig } from '../config.js';
import { LARGE_JSON_BODY_LIMIT } from '../middleware/bodyParsers.js';
import { getServiceClient } from '../supabase.js';
import { getPlatformEditionOrNull } from '../services/platformRegion.js';
import { requirePlatformAdmin } from '../lib/workspaceAuth.js';
import { recordAudit } from '../services/auditLog.js';
import {
  describeTargetError,
  fetchSchemaStatements,
  inspectTarget,
  isLikelyPostgresUrl,
  runSelfhostMigration,
} from '../services/database/selfhostMigration.js';
import { compareWithTarget } from '../services/database/inventoryCompare.js';
import { generateSqlDump } from '../services/database/sqlDump.js';
import { listBackupTables } from '../services/database/archiveExport.js';
import { exportTablePages } from '../services/database/tableExport.js';
import { createGzip } from 'node:zlib';
import { pipeline } from 'node:stream/promises';
import {
  DatabaseBackupError,
  databaseBackupStatus,
  deleteDatabaseBackup,
  downloadDatabaseBackup,
  getBackupSettings,
  saveBackupSettings,
  startDatabaseBackup,
  testBackupDestination,
  toRunView,
  backupStorageVendors,
  type DestinationTestInput,
} from '../services/backup/databaseBackup.js';
import {
  applyBackupSettingsUpdate,
  backupSettingsUpdateSchema,
  backupSettingsView,
  BackupSettingsError,
} from '../services/backup/databaseBackupSettings.js';

export const adminDatabaseRouter = Router();

// A JSON backup is rows, not one long string, so the app's parser would refuse
// a large one: it leaves this path alone (OWN_BODY_PATHS), and the body is
// read here, behind adminRouter's gate.
adminDatabaseRouter.use('/restore', json({ limit: LARGE_JSON_BODY_LIMIT, inflate: false }));

function serverConfigOf(req: Request): ServerConfig {
  return (req as Request & { serverConfig?: ServerConfig }).serverConfig as ServerConfig;
}

const scopeSchema = z.object({
  scope: z.enum(['data', 'full']).default('data'),
});

/**
 * One row for a purge or a restore: who, when, what, and how many rows of
 * which table. Both empty the change trail itself, so it is written once they
 * are done, as the first row of what comes after.
 */
async function recordMaintenance(
  req: Request, sb: SupabaseClient, actorId: string,
  action: string, about: Record<string, unknown>, rowsByTable: Record<string, number>,
): Promise<void> {
  await recordAudit(serverConfigOf(req), sb, {
    workspace_id: null,
    user_id: actorId,
    action,
    entity_type: 'database',
    entity_id: null,
    old_value: null,
    new_value: { ...about, rows: Object.values(rowsByTable).reduce((n, x) => n + Number(x), 0), rows_by_table: rowsByTable },
    ip_address: req.ip?.slice(0, 64) || null,
  });
}

// ─── Backup (streamed table-by-table as downloadable JSON) ───────────────
// A single admin_export_database() call serialises the whole database in one
// statement and trips Postgres' statement_timeout. Instead we list the tables
// and stream each one in pages, writing the JSON document as we go.
const EXPORT_PAGE_SIZE = 1000;

/**
 * Ends an export that cannot be finished. Its answer has begun, so the status
 * can no longer say so: only a broken connection makes the browser's download
 * fail, where a normal end would save the part as if it were the whole.
 */
function breakOff(res: Response, what: string, err: unknown) {
  console.error(`[admin-database] ${what} stopped half way:`, (err as Error)?.message);
  res.destroy();
}

adminDatabaseRouter.get('/backup', async (req, res) => {
  const actorId = await requirePlatformAdmin(req, res);
  if (!actorId) return;
  const config = serverConfigOf(req);
  const sb = getServiceClient(config);
  // ?full=1 → include the schema (DDL) so the dump can rebuild an empty database.
  const includeSchema = req.query.full === '1' || req.query.full === 'true';

  // public's tables, then billing_v2_archive's (migration 268) as
  // 'billing_v2_archive.<table>': billing v2's records are part of a backup.
  let tableNames: string[];
  let schema: string[] = [];
  try {
    tableNames = await listBackupTables(sb, actorId);
    // Read in pages: one call returns at most DATABASE_MAX_ROWS statements,
    // which ends before the keys, triggers, policies and grants.
    if (includeSchema) schema = await fetchSchemaStatements(sb, actorId, () => undefined);
  } catch (err) {
    return res.status(500).json({ error: (err as Error).message });
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="${includeSchema ? 'full_' : ''}backup_${stamp}.json"`,
  );

  res.write(
    `{"version":1,"scope":${JSON.stringify(includeSchema ? 'full' : 'all')},"exported_at":${JSON.stringify(new Date().toISOString())},` +
      (includeSchema ? `"schema":${JSON.stringify(schema)},` : '') +
      `"tables":{`,
  );


  // Each page is written as it arrives, so the backend holds one page
  // (EXPORT_PAGE_SIZE rows) at a time, never a whole table: one large table
  // used to be collected and JSON.stringify'd in one piece, which could pass
  // V8's string limit and take down the backend both brands share.
  let closed = false;
  res.on('close', () => { closed = true; });
  const write = async (chunk: string) => {
    if (closed) throw new Error('client disconnected');
    if (!res.write(chunk)) {
      await new Promise<void>((resolve) => {
        const done = () => { res.off('drain', done); res.off('close', done); resolve(); };
        res.on('drain', done);
        res.on('close', done);
      });
    }
  };

  let first = true;
  try {
    for (const table of tableNames) {
      await write(`${first ? '' : ','}${JSON.stringify(table)}:[`);
      first = false;
      let firstRow = true;
      for await (const page of exportTablePages(sb, actorId, table, EXPORT_PAGE_SIZE)) {
        await write(`${firstRow ? '' : ','}${page.map((row) => JSON.stringify(row)).join(',')}`);
        firstRow = false;
      }
      await write(']');
    }
    await write('}}');
    res.end();
  } catch (err) {
    if (closed) return;
    breakOff(res, 'the JSON backup', err);
  }
});


// ─── Restore ─────────────────────────────────────────────────────────────
// admin_restore_backup (412) loads every table of the file, after its structure
// when it is asked to, or changes nothing: a table that cannot be loaded is an
// error here, never a success. The current data goes, so the request says that
// this is meant, as /purge's does.

/**
 * Whether this database ran migrations the file was made without. Its
 * structure is then the newer one, and the file's would put older functions
 * back while the migration ledger says they are up to date.
 */
async function structureIsNewerThan(sb: SupabaseClient, actorId: string, tables: Record<string, unknown>): Promise<boolean> {
  const LEDGER = '_schema_migrations';
  if (!(await listBackupTables(sb, actorId)).includes(LEDGER)) return false;
  const rows = Array.isArray(tables[LEDGER]) ? (tables[LEDGER] as ({ filename?: unknown } | null)[]) : [];
  const inFile = new Set(rows.map((r) => r?.filename));
  for await (const page of exportTablePages(sb, actorId, LEDGER, EXPORT_PAGE_SIZE)) {
    if (page.some((r) => !inFile.has(r.filename))) return true;
  }
  return false;
}

adminDatabaseRouter.post('/restore', async (req, res) => {
  const actorId = await requirePlatformAdmin(req, res);
  if (!actorId) return;
  if (req.body?.confirm !== 'RESTORE') {
    return res.status(400).json({ error: 'Confirmation required' });
  }
  const payload = req.body.payload;
  if (!payload || typeof payload !== 'object' || !payload.tables || typeof payload.tables !== 'object') {
    return res.status(400).json({ error: 'Invalid backup payload' });
  }
  // The mark older versions left in an export that stopped half way.
  if ('__error__' in payload.tables) {
    return res.status(400).json({ error: 'backup_incomplete' });
  }
  const config = serverConfigOf(req);
  const sb = getServiceClient(config);

  // Full dumps carry the DDL: the structure is rebuilt first, then the rows
  // are loaded, in one transaction.
  const hasStructure = Array.isArray(payload.schema) && payload.schema.length > 0;
  let schemaKept = false;
  if (hasStructure) {
    try {
      schemaKept = await structureIsNewerThan(sb, actorId, payload.tables);
    } catch (err) {
      return res.status(500).json({ error: (err as Error).message });
    }
  }

  const { data, error } = await sb.rpc('admin_restore_backup', {
    _actor_user_id: actorId,
    _payload: payload,
    _with_structure: hasStructure && !schemaKept,
  });
  if (error) return res.status(500).json({ error: error.message });
  // Rows the file holds twice, and rows whose parent it does not hold (331).
  const { schema = null, restored = {}, skipped = {}, adjusted = {} } = (data ?? {}) as {
    schema?: unknown; restored?: Record<string, number>; skipped?: Record<string, number>; adjusted?: Record<string, number>;
  };
  if (Object.keys({ ...skipped, ...adjusted }).length > 0) {
    console.warn('[admin-database] restore: rows not loaded as they were:', JSON.stringify({ skipped, adjusted }));
  }
  await recordMaintenance(req, sb, actorId, 'admin.database.restored', {
    backup_taken_at: typeof payload.exported_at === 'string' ? payload.exported_at.slice(0, 40) : null,
    with_structure: hasStructure && !schemaKept,
  }, restored);
  res.json({ ok: true, result: data, schema, schemaKept });
});


// ─── Purge ───────────────────────────────────────────────────────────────
adminDatabaseRouter.post('/purge', async (req, res) => {
  const actorId = await requirePlatformAdmin(req, res);
  if (!actorId) return;
  const parsed = scopeSchema.safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ error: 'Invalid scope' });
  if (req.body?.confirm !== 'DELETE') {
    return res.status(400).json({ error: 'Confirmation required' });
  }
  const config = serverConfigOf(req);
  const sb = getServiceClient(config);
  const { data, error } = await sb.rpc('admin_purge_database', {
    _actor_user_id: actorId,
    _scope: parsed.data.scope,
  });
  if (error) return res.status(500).json({ error: error.message });
  await recordMaintenance(req, sb, actorId, 'admin.database.purged', { scope: parsed.data.scope },
    (data as { rows_deleted?: Record<string, number> } | null)?.rows_deleted ?? {});
  res.json({ ok: true, result: data });
});


// ─── One-click migration to a self-hosted Supabase / PostgreSQL target ───
const migrateSchema = z.object({
  connectionString: z.string().min(10),
  includeSchema: z.boolean().default(true),
  truncateTarget: z.boolean().default(false),
});

adminDatabaseRouter.post('/migrate/test', async (req, res) => {
  const actorId = await requirePlatformAdmin(req, res);
  if (!actorId) return;
  const connectionString = String(req.body?.connectionString ?? '');
  if (!isLikelyPostgresUrl(connectionString)) {
    return res.status(400).json({ error: 'invalid_connection_string' });
  }
  try {
    const info = await inspectTarget(connectionString);
    res.json({ ok: true, ...info });
  } catch (err) {
    const { code, detail } = describeTargetError(err);
    res.status(502).json({ error: code, detail });
  }
});

// Exact structure + row-count comparison between source and target.
adminDatabaseRouter.post('/migrate/compare', async (req, res) => {
  const actorId = await requirePlatformAdmin(req, res);
  if (!actorId) return;
  const connectionString = String(req.body?.connectionString ?? '');
  if (!isLikelyPostgresUrl(connectionString)) {
    return res.status(400).json({ error: 'invalid_connection_string' });
  }
  const sb = getServiceClient(serverConfigOf(req));
  try {
    const result = await compareWithTarget(sb, actorId, connectionString);
    res.json({ ok: true, ...result });
  } catch (err) {
    const message = (err as Error).message ?? '';
    if (message.startsWith('source_inventory_failed')) {
      return res.status(500).json({ error: 'source_inventory_failed', detail: message });
    }
    const { code, detail } = describeTargetError(err);
    res.status(502).json({ error: code, detail });
  }
});

adminDatabaseRouter.post('/migrate/run', async (req, res) => {
  const actorId = await requirePlatformAdmin(req, res);
  if (!actorId) return;
  const parsed = migrateSchema.safeParse(req.body ?? {});
  if (!parsed.success || !isLikelyPostgresUrl(parsed.data.connectionString)) {
    return res.status(400).json({ error: 'invalid_request' });
  }
  const config = serverConfigOf(req);
  const sb = getServiceClient(config);

  res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache');
  // Long-running stream — keep proxies from buffering it.
  res.setHeader('X-Accel-Buffering', 'no');
  const emit = (event: Record<string, unknown>) => {
    res.write(`${JSON.stringify(event)}\n`);
  };

  try {
    await runSelfhostMigration(
      sb,
      actorId,
      {
        connectionString: parsed.data.connectionString!,
        includeSchema: parsed.data.includeSchema ?? true,
        truncateTarget: parsed.data.truncateTarget ?? false,
      },
      emit,
    );
  } catch (err) {
    emit({ type: 'error', message: (err as Error).message });
  } finally {
    res.end();
  }
});

// ─── Full SQL dump (.sql.gz) for import into a self-hosted Supabase ──────
adminDatabaseRouter.get('/dump.sql.gz', async (req, res) => {
  const actorId = await requirePlatformAdmin(req, res);
  if (!actorId) return;
  const sb = getServiceClient(serverConfigOf(req));
  const includeSchema = req.query.schema !== '0';
  const includeData = req.query.data !== '0';

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  res.setHeader('Content-Type', 'application/gzip');
  res.setHeader('Content-Encoding', 'identity');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Accel-Buffering', 'no');
  res.setHeader('Content-Disposition', `attachment; filename="database_${stamp}.sql.gz"`);

  try {
    await pipeline(generateSqlDump(sb, actorId, { includeSchema, includeData }), createGzip({ level: 6 }), res);
  } catch (err) {
    // The browser went away: there is nobody left to tell.
    if ((err as NodeJS.ErrnoException)?.code === 'ERR_STREAM_PREMATURE_CLOSE') return;
    breakOff(res, 'the SQL dump', err);
  }
});


// ─── Database backups (pg_dump): settings, run, history, download ────────
function backupFail(res: Response, err: unknown) {
  if (err instanceof DatabaseBackupError) {
    return res.status(err.status).json({ error: err.code, detail: err.detail });
  }
  if (err instanceof BackupSettingsError) return res.status(400).json({ error: err.code });
  console.warn('[db-backup] request failed:', (err as Error)?.message);
  return res.status(500).json({ error: 'backup_request_failed' });
}

adminDatabaseRouter.get('/backups', async (req, res) => {
  const actorId = await requirePlatformAdmin(req, res);
  if (!actorId) return;
  try {
    res.setHeader('Cache-Control', 'no-store');
    res.json(await databaseBackupStatus(serverConfigOf(req)));
  } catch (err) { backupFail(res, err); }
});

adminDatabaseRouter.put('/backups/settings', async (req, res) => {
  const actorId = await requirePlatformAdmin(req, res);
  if (!actorId) return;
  const parsed = backupSettingsUpdateSchema.safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ error: 'invalid_request' });
  const config = serverConfigOf(req);
  try {
    if (parsed.data.destination === 'storage') {
      const vendors = await backupStorageVendors(config);
      if (!vendors.some((v) => v.name === parsed.data.storageProvider)) {
        return res.status(400).json({ error: 'storage_provider_not_configured' });
      }
    }
    const next = applyBackupSettingsUpdate(await getBackupSettings(config), parsed.data, {
      masterKey: config.pluginSecretsMasterKey,
      actorId,
      edition: await getPlatformEditionOrNull(config),
    });
    await saveBackupSettings(config, next);
    res.json({ ok: true, settings: backupSettingsView(next) });
  } catch (err) { backupFail(res, err); }
});

const backupRunSchema = z.object({
  destination: z.enum(['local', 'storage', 'ftp']).optional(),
  storageProvider: z.string().trim().max(64).nullable().optional(),
});

// Starts a backup and answers at once with the running record; the page
// polls GET /backups until it settles.
adminDatabaseRouter.post('/backups/run', async (req, res) => {
  const actorId = await requirePlatformAdmin(req, res);
  if (!actorId) return;
  const parsed = backupRunSchema.safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ error: 'invalid_request' });
  try {
    const { run, job } = await startDatabaseBackup(serverConfigOf(req), {
      trigger: 'manual',
      actorId,
      destination: parsed.data.destination,
      storageProvider: parsed.data.storageProvider,
    });
    job.catch(() => undefined);
    res.status(202).json({ ok: true, run: toRunView(run) });
  } catch (err) { backupFail(res, err); }
});

const backupTestSchema = z.object({
  destination: z.enum(['local', 'storage', 'ftp']),
  storageProvider: z.string().trim().max(64).nullable().optional(),
  ftp: backupSettingsUpdateSchema.shape.ftp,
});

adminDatabaseRouter.post('/backups/test', async (req, res) => {
  const actorId = await requirePlatformAdmin(req, res);
  if (!actorId) return;
  const parsed = backupTestSchema.safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ error: 'invalid_request' });
  try {
    res.json(await testBackupDestination(serverConfigOf(req), parsed.data as DestinationTestInput));
  } catch (err) { backupFail(res, err); }
});

adminDatabaseRouter.get('/backups/:id/download', async (req, res) => {
  const actorId = await requirePlatformAdmin(req, res);
  if (!actorId) return;
  let download;
  try {
    download = await downloadDatabaseBackup(serverConfigOf(req), req.params.id);
  } catch (err) {
    return backupFail(res, err);
  }
  res.setHeader('Content-Type', 'application/octet-stream');
  res.setHeader('Content-Length', String(download.bytes));
  res.setHeader('Content-Disposition', `attachment; filename="${download.fileName}"`);
  res.setHeader('Cache-Control', 'no-store');
  try {
    await pipeline(download.stream, res);
  } catch {
    res.destroy();
  }
});

adminDatabaseRouter.delete('/backups/:id', async (req, res) => {
  const actorId = await requirePlatformAdmin(req, res);
  if (!actorId) return;
  try {
    await deleteDatabaseBackup(serverConfigOf(req), req.params.id, { force: req.query.force === '1' });
    res.json({ ok: true });
  } catch (err) { backupFail(res, err); }
});
