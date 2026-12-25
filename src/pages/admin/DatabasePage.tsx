import { useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Tabs, TabsContent } from '@/components/ui/tabs';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { AdminPageHeader, AdminPanel, AdminTabsList, AdminTabsTrigger } from '@/components/admin/AdminUi';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Separator } from '@/components/ui/separator';
import { cn } from '@/lib/utils';
import {
  Database, Download, Server, FolderSync, ArrowRightLeft, GitCompare,
  AlertCircle, CheckCircle, Loader2, Trash2, ShieldAlert, Upload, DatabaseBackup, History,
} from 'lucide-react';
import { toast } from '@/lib/toast';
import { useTranslation, type TranslationKey } from '@/i18n';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { DatabaseBackupsSection } from '@/components/admin/database/DatabaseBackupsSection';
import { downloadDatabaseBackup, restoreDatabaseBackup, purgeDatabase, testSelfhostTarget, streamSelfhostMigration, compareSelfhostTarget, downloadSqlDump, type DbCompareResult } from '@/lib/api';

const errorMessage = (e: unknown): string => (e instanceof Error ? e.message : '');

/** What to say when an export was not downloaded. */
const downloadError = (e: unknown, t: ReturnType<typeof useTranslation>['t']): string =>
  (errorMessage(e) === 'download_incomplete' ? t('admin.database.downloadIncomplete') : errorMessage(e)) || t('admin.database.opFailed');

/** One action of a panel: what it does on the start, its button on the end (under it on a phone). */
function ActionRow({ title, hint, tone, children }: { title: string; hint: string; tone?: 'warning' | 'danger'; children: ReactNode }) {
  return (
    <div
      className={cn(
        'flex flex-col gap-3 rounded-lg border p-4 sm:flex-row sm:items-center sm:justify-between',
        tone === 'warning' && 'border-warning/30 bg-warning/5',
        tone === 'danger' && 'border-destructive/40 bg-destructive/5',
      )}
    >
      <div className="min-w-0 text-start">
        <p className="text-sm font-medium text-foreground">{title}</p>
        <p className="text-xs text-muted-foreground">{hint}</p>
      </div>
      <div className="flex shrink-0 [&>button]:w-full sm:[&>button]:w-auto">{children}</div>
    </div>
  );
}

/** A dialog for what cannot be undone: its button works once `word` is typed. */
function TypeToConfirmDialog({ word, title, description, body, action, icon, working, onConfirm, onClose }: {
  word: string; title: string; description: string; body: string; action: string; icon: ReactNode;
  working: boolean; onConfirm: () => void; onClose: () => void;
}) {
  const { t, dir } = useTranslation();
  const [typed, setTyped] = useState('');
  return (
    <Dialog open onOpenChange={open => { if (!open && !working) onClose(); }}>
      <DialogContent dir={dir} className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="text-start">{title}</DialogTitle>
          <DialogDescription className="break-words text-start">{description}</DialogDescription>
        </DialogHeader>
        <div className="space-y-2 text-start">
          <p className="text-xs text-muted-foreground">{body}</p>
          <Input
            value={typed}
            onChange={e => setTyped(e.target.value)}
            placeholder={word}
            aria-label={body}
            className="bg-input border-border text-foreground text-start"
          />
        </div>
        <DialogFooter className="gap-2">
          <Button variant="ghost" disabled={working} onClick={onClose}>
            {t('admin.database.cancel')}
          </Button>
          <Button variant="destructive" disabled={typed.trim() !== word || working} onClick={onConfirm} className="gap-2">
            {working ? <Loader2 className="h-4 w-4 animate-spin" /> : icon}
            {working ? t('admin.database.working') : action}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function MaintenanceCard() {
  const { t } = useTranslation();
  const fileRef = useRef<HTMLInputElement>(null);
  const fullFileRef = useRef<HTMLInputElement>(null);

  const [busy, setBusy] = useState<null | 'backup' | 'fullBackup' | 'restore' | 'fullRestore' | 'data' | 'full'>(null);
  const [confirmScope, setConfirmScope] = useState<null | 'data' | 'full'>(null);
  const [restoreFile, setRestoreFile] = useState<null | { file: File; full: boolean }>(null);

  const handleBackup = async (full = false) => {
    setBusy(full ? 'fullBackup' : 'backup');
    try {
      await downloadDatabaseBackup(full);
      toast.success(t('admin.database.backupDownloaded'));
    } catch (e) {
      toast.error(downloadError(e, t));
    } finally {
      setBusy(null);
    }
  };


  const closeRestore = () => {
    setRestoreFile(null);
    // The same file can be chosen again.
    if (fileRef.current) fileRef.current.value = '';
    if (fullFileRef.current) fullFileRef.current.value = '';
  };

  const runRestore = async () => {
    if (!restoreFile) return;
    const { file, full } = restoreFile;
    setBusy(full ? 'fullRestore' : 'restore');
    try {
      const payload = JSON.parse(await file.text());
      const res = await restoreDatabaseBackup(payload);
      if (res.schema && res.schema.failed_count > 0) {
        toast.warning(t('admin.database.schemaPartial', { count: res.schema.failed_count }));
      } else {
        toast.success(t(res.schemaKept ? 'admin.database.restoreDoneSchemaKept' : 'admin.database.restoreDone'));
      }
    } catch (e) {
      const message = errorMessage(e);
      // '<table>: <reason>' is the server's: that table stopped it, and all of it was undone.
      const [, table, reason] = /^(\w+): (.+)$/s.exec(message) ?? [];
      toast.error(
        message === 'backup_incomplete' ? t('admin.database.backupIncomplete')
          : table ? t('admin.database.restoreTableFailed', { table, reason })
            : message || t('admin.database.opFailed'),
      );
    } finally {
      setBusy(null);
      closeRestore();
    }
  };


  const runPurge = async () => {
    if (!confirmScope) return;
    setBusy(confirmScope);
    try {
      await purgeDatabase(confirmScope);
      // Starting over takes the providers too: nobody can sign up before they are set again.
      if (confirmScope === 'full') toast.warning(t('admin.database.purgeAllDone'), { duration: 20_000 });
      else toast.success(t('admin.database.purgeDone'));
      setConfirmScope(null);
    } catch (e) {
      toast.error(errorMessage(e) || t('admin.database.opFailed'));
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      <div className="grid gap-6 xl:grid-cols-2">
        <AdminPanel icon={Download} title={t('adminPages.dataStorage.database.downloads')} description={t('adminPages.dataStorage.database.downloadsDesc')}>
          <div className="space-y-3">
          <ActionRow title={t('admin.database.downloadBackup')} hint={t('admin.database.downloadBackupDesc')}>
            <Button onClick={() => void handleBackup(false)} disabled={busy !== null} className="gap-2">
              {busy === 'backup' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
              {busy === 'backup' ? t('admin.database.working') : t('admin.database.downloadBackup')}
            </Button>
          </ActionRow>
          <ActionRow title={t('admin.database.downloadFullBackup')} hint={t('admin.database.downloadFullBackupDesc')}>
            <Button onClick={() => void handleBackup(true)} disabled={busy !== null} className="gap-2">
              {busy === 'fullBackup' ? <Loader2 className="h-4 w-4 animate-spin" /> : <DatabaseBackup className="h-4 w-4" />}
              {busy === 'fullBackup' ? t('admin.database.working') : t('admin.database.downloadFullBackup')}
            </Button>
          </ActionRow>
          </div>
        </AdminPanel>
        <AdminPanel icon={Upload} tone="sky" title={t('adminPages.dataStorage.database.restore')} description={t('adminPages.dataStorage.database.restoreDesc')}>
          <div className="space-y-3">
          <ActionRow title={t('admin.database.restoreBackup')} hint={t('admin.database.restoreBackupDesc')}>
            <input
              ref={fileRef}
              type="file"
              accept="application/json,.json"
              className="hidden"
              onChange={e => { const f = e.target.files?.[0]; if (f) setRestoreFile({ file: f, full: false }); }}
            />
            <Button
              variant="outline"
              disabled={busy !== null}
              onClick={() => fileRef.current?.click()}
              className="gap-2"
            >
              {busy === 'restore' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
              {busy === 'restore' ? t('admin.database.working') : t('admin.database.selectBackupFile')}
            </Button>
          </ActionRow>
          <ActionRow title={t('admin.database.restoreFullBackup')} hint={t('admin.database.restoreFullBackupDesc')}>
            <input
              ref={fullFileRef}
              type="file"
              accept="application/json,.json"
              className="hidden"
              onChange={e => { const f = e.target.files?.[0]; if (f) setRestoreFile({ file: f, full: true }); }}
            />
            <Button
              variant="outline"
              disabled={busy !== null}
              onClick={() => fullFileRef.current?.click()}
              className="gap-2"
            >
              {busy === 'fullRestore' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
              {busy === 'fullRestore' ? t('admin.database.working') : t('admin.database.selectBackupFile')}
            </Button>
          </ActionRow>
          </div>
        </AdminPanel>
      </div>

      <AdminPanel
        icon={ShieldAlert}
        tone="danger"
        title={t('adminPages.dataStorage.database.danger')}
        description={`${t('admin.database.maintenanceDesc')} ${t('adminPages.dataStorage.database.dangerDesc')}`}
        className="border-destructive/30"
      >
        <div className="space-y-3">
          <ActionRow title={t('admin.database.purgeData')} hint={t('admin.database.purgeDataDesc')} tone="warning">
            <Button
              variant="outline"
              disabled={busy !== null}
              onClick={() => setConfirmScope('data')}
              className="gap-2 border-warning/50 text-warning hover:bg-warning/10"
            >
              <Trash2 className="h-4 w-4" />
              {t('admin.database.purgeData')}
            </Button>
          </ActionRow>
          <ActionRow title={t('admin.database.purgeAll')} hint={t('admin.database.purgeAllDesc')} tone="danger">
            <Button
              variant="destructive"
              disabled={busy !== null}
              onClick={() => setConfirmScope('full')}
              className="gap-2"
            >
              <Trash2 className="h-4 w-4" />
              {t('admin.database.purgeAll')}
            </Button>
          </ActionRow>
        </div>
      </AdminPanel>

      {confirmScope && (
        <TypeToConfirmDialog
          word="DELETE"
          title={t('admin.database.purgeConfirmTitle')}
          description={confirmScope === 'full' ? t('admin.database.purgeAllDesc') : t('admin.database.purgeDataDesc')}
          body={t('admin.database.purgeConfirmBody')}
          action={t('admin.database.confirm')}
          icon={<Trash2 className="h-4 w-4" />}
          working={busy === 'data' || busy === 'full'}
          onConfirm={() => void runPurge()}
          onClose={() => setConfirmScope(null)}
        />
      )}

      {restoreFile && (
        <TypeToConfirmDialog
          word="RESTORE"
          title={t('admin.database.restoreConfirmTitle')}
          description={t('admin.database.restoreConfirmDesc', { file: restoreFile.file.name })}
          body={t('admin.database.restoreConfirmBody')}
          action={t('admin.database.restoreConfirm')}
          icon={<Upload className="h-4 w-4" />}
          working={busy === 'restore' || busy === 'fullRestore'}
          onConfirm={() => void runRestore()}
          onClose={closeRestore}
        />
      )}
    </>
  );
}

function BackupTab() {
  const { dir } = useTranslation();
  return (
    <div dir={dir} className="space-y-6 text-start">
      <MaintenanceCard />
      <DatabaseBackupsSection />
    </div>
  );
}

function MigrationTab() {
  const { t, dir } = useTranslation();

  const [connectionString, setConnectionString] = useState('');
  const [includeSchema, setIncludeSchema] = useState(true);
  const [truncateTarget, setTruncateTarget] = useState(false);
  const [testing, setTesting] = useState(false);
  const [running, setRunning] = useState(false);
  const [targetInfo, setTargetInfo] = useState<{ database: string; tableCount: number } | null>(null);
  const [log, setLog] = useState<string[]>([]);

  const append = (line: string) => setLog(prev => [...prev.slice(-300), line]);

  const handleTest = async () => {
    setTesting(true);
    setTargetInfo(null);
    try {
      const info = await testSelfhostTarget(connectionString.trim());
      setTargetInfo({ database: info.database, tableCount: info.tableCount });
      toast.success(t('admin.database.migrationConnected', { db: info.database, tables: info.tableCount }));
    } catch (e) {
      const code = errorMessage(e);
      const known = {
        target_host_not_found: 'admin.database.target_host_not_found',
        target_connection_refused: 'admin.database.target_connection_refused',
        target_unreachable: 'admin.database.target_unreachable',
        target_auth_failed: 'admin.database.target_auth_failed',
        target_database_missing: 'admin.database.target_database_missing',
        target_tls_error: 'admin.database.target_tls_error',
        target_connect_failed: 'admin.database.target_connect_failed',
        invalid_connection_string: 'admin.database.invalid_connection_string',
        migration_backend_not_deployed: 'admin.database.migrationBackendNotDeployed',
      } as const;
      const key = known[code as keyof typeof known];
      toast.error(key ? t(key) : code || t('admin.database.opFailed'));
    } finally {
      setTesting(false);
    }
  };

  const handleRun = async () => {
    setRunning(true);
    setLog([]);
    try {
      await streamSelfhostMigration(
        { connectionString: connectionString.trim(), includeSchema, truncateTarget },
        event => {
          if (event.type === 'stage') append(`• ${String(event.stage)}`);
          else if (event.type === 'schemaDone') append(`• schema: ${event.applied}/${event.total} (failed ${event.failed})`);
          else if (event.type === 'tables') append(`• tables: ${event.total}`);
          else if (event.type === 'tableDone') append(`✓ ${event.table} — ${event.rows} rows${event.skipped ? ` (${event.skipped})` : ''}`);
          else if (event.type === 'warn') append(`! ${event.message}`);
          else if (event.type === 'error') append(`✗ ${event.message}`);
          else if (event.type === 'done') {
            append(`✓ ${t('admin.database.migrationDone', { tables: event.tables, rows: event.rows })}`);
            toast.success(t('admin.database.migrationDone', { tables: event.tables, rows: event.rows }));
          }
        },
      );
    } catch (e) {
      append(`✗ ${errorMessage(e) || 'error'}`);
      toast.error(errorMessage(e) || t('admin.database.migrationFailed'));
    } finally {
      setRunning(false);
    }
  };

  const canRun = connectionString.trim().length > 10 && !running && !testing;

  return (
    <div dir={dir} className="space-y-6 text-start">
      <AdminPanel icon={ArrowRightLeft} tone="info" title={t('admin.database.migrationTitle')} description={t('admin.database.migrationDesc')}>
        <div className="space-y-5">
          <div className="space-y-2 text-start">
            <Label className="text-xs text-muted-foreground">{t('admin.database.migrationConnLabel')}</Label>
            <Input
              dir="ltr"
              value={connectionString}
              onChange={e => setConnectionString(e.target.value)}
              placeholder="postgresql://postgres:PASSWORD@db.example.com:5432/postgres"
              className="bg-input border-border text-foreground font-mono text-xs text-left"
              disabled={running}
            />
            <p className="text-xs text-muted-foreground">{t('admin.database.migrationConnHint')}</p>
          </div>

          <div className="space-y-3 rounded-md border border-border p-4">
            <div className="flex items-center justify-between gap-3">
              <Label className="text-xs text-foreground">{t('admin.database.migrationIncludeSchema')}</Label>
              <Switch checked={includeSchema} onCheckedChange={setIncludeSchema} disabled={running} />
            </div>
            <Separator />
            <div className="flex items-center justify-between gap-3">
              <Label className="text-xs text-foreground">{t('admin.database.migrationTruncate')}</Label>
              <Switch checked={truncateTarget} onCheckedChange={setTruncateTarget} disabled={running} />
            </div>
          </div>

          {targetInfo && (
            <div className="flex items-center gap-3 rounded-md border border-success/30 bg-success/5 p-3">
              <CheckCircle className="h-4 w-4 text-success shrink-0" />
              <p className="text-xs text-success">
                {t('admin.database.migrationConnected', { db: targetInfo.database, tables: targetInfo.tableCount })}
              </p>
            </div>
          )}

          <div className="flex items-center gap-3 rounded-md border border-warning/30 bg-warning/5 p-3 text-start">
            <AlertCircle className="h-5 w-5 text-warning shrink-0" />
            <p className="text-xs text-warning">{t('admin.database.migrationPending')}</p>
          </div>

          <div className="flex flex-wrap gap-3">
            <Button
              variant="outline"
              onClick={() => void handleTest()}
              disabled={!canRun}
              className="gap-2"
            >
              {testing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Server className="h-4 w-4" />}
              {testing ? t('admin.database.migrationTesting') : t('admin.database.migrationTest')}
            </Button>
            <Button onClick={() => void handleRun()} disabled={!canRun} className="gap-2">
              {running ? <Loader2 className="h-4 w-4 animate-spin" /> : <FolderSync className="h-4 w-4" />}
              {running ? t('admin.database.migrationRunning') : t('admin.database.startMigration')}
            </Button>
          </div>

          {log.length > 0 && (
            <div className="space-y-2">
              <p className="text-xs font-medium text-muted-foreground">{t('admin.database.migrationLog')}</p>
              <pre dir="ltr" className="max-h-72 overflow-auto rounded-md border border-border bg-muted/40 p-3 text-left text-[11px] leading-5 text-foreground">
                {log.join('\n')}
              </pre>
            </div>
          )}
        </div>
      </AdminPanel>

      <SqlDumpSection />

      <CompareSection connectionString={connectionString} />
    </div>
  );
}

function SqlDumpSection() {
  const { t, dir } = useTranslation();
  const [busy, setBusy] = useState(false);

  const run = async () => {
    setBusy(true);
    try {
      await downloadSqlDump();
      toast.success(t('admin.database.dumpReady'));
    } catch (e) {
      toast.error(downloadError(e, t));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AdminPanel icon={DatabaseBackup} tone="violet" title={t('admin.database.dumpTitle')} description={t('admin.database.dumpDesc')}>
      <div className="space-y-3">
        <Button onClick={() => void run()} disabled={busy} className="gap-2">
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
          {busy ? t('admin.database.dumpPreparing') : t('admin.database.dumpButton')}
        </Button>
        <pre dir="ltr" className="overflow-auto rounded-md border border-border bg-muted/40 p-3 text-left text-[11px] leading-5 text-muted-foreground">
          {t('admin.database.dumpHint')}
        </pre>
      </div>
    </AdminPanel>
  );
}

function DiffList({ title, items }: { title: string; items: string[] }) {
  if (items.length === 0) return null;
  return (
    <div className="space-y-1">
      <p className="text-[11px] font-medium text-muted-foreground">{title} ({items.length})</p>
      <div dir="ltr" className="max-h-40 overflow-auto rounded-md border border-border bg-muted/40 p-2 text-left text-[11px] leading-5 font-mono text-foreground">
        {items.join('\n')}
      </div>
    </div>
  );
}

function CompareRow({ label, source, target, missing, extra }: { label: string; source: ReactNode; target: ReactNode; missing: ReactNode; extra: ReactNode }) {
  const { t } = useTranslation();
  return (
    <TableRow>
      <TableCell data-primary data-label={t('admin.database.compareSection')} className="font-medium">{label}</TableCell>
      <TableCell data-label={t('admin.database.sourceDb')} className="tabular-nums">{source}</TableCell>
      <TableCell data-label={t('admin.database.targetDb')} className="tabular-nums">{target}</TableCell>
      <TableCell data-label={t('admin.database.compareMissing')} className="tabular-nums">{missing}</TableCell>
      <TableCell data-label={t('admin.database.compareExtra')} className="tabular-nums">{extra}</TableCell>
    </TableRow>
  );
}

function CompareSection({ connectionString }: { connectionString: string }) {
  const { t, dir } = useTranslation();
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<DbCompareResult | null>(null);

  const run = async () => {
    setLoading(true);
    setResult(null);
    try {
      const res = await compareSelfhostTarget(connectionString.trim());
      setResult(res);
      if (res.identical) toast.success(t('admin.database.compareIdentical'));
      else toast.warning(t('admin.database.compareDifferent'));
    } catch (e) {
      toast.error(errorMessage(e) || t('admin.database.opFailed'));
    } finally {
      setLoading(false);
    }
  };

  return (
    <AdminPanel icon={GitCompare} tone="sky" title={t('admin.database.compareTitle')} description={t('admin.database.compareDesc')}>
      <div className="space-y-4">
        <Button
          variant="outline"
          onClick={() => void run()}
          disabled={loading || connectionString.trim().length < 10}
          className="gap-2"
        >
          {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <GitCompare className="h-4 w-4" />}
          {loading ? t('admin.database.comparing') : t('admin.database.compareRun')}
        </Button>

        {result && (
          <div className="space-y-4">
            <div
              className={cn(
                'flex items-center gap-3 rounded-md border p-3',
                result.identical ? 'border-success/30 bg-success/5' : 'border-warning/30 bg-warning/5',
              )}
            >
              {result.identical ? <CheckCircle className="h-4 w-4 text-success shrink-0" /> : <AlertCircle className="h-4 w-4 text-warning shrink-0" />}
              <p className={cn('text-xs', result.identical ? 'text-success' : 'text-warning')}>
                {result.identical ? t('admin.database.compareIdentical') : t('admin.database.compareDifferent')}
              </p>
            </div>

            <div className="overflow-hidden rounded-lg border">
              <Table className="admin-table-cards text-xs">
                <TableHeader>
                  <TableRow>
                    <TableHead>{t('admin.database.compareSection')}</TableHead>
                    <TableHead>{t('admin.database.sourceDb')}</TableHead>
                    <TableHead>{t('admin.database.targetDb')}</TableHead>
                    <TableHead>{t('admin.database.compareMissing')}</TableHead>
                    <TableHead>{t('admin.database.compareExtra')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  <CompareRow
                    label={t('admin.database.compareTables')}
                    source={result.sourceTables}
                    target={result.targetTables}
                    missing={result.tables.missingOnTarget.length}
                    extra={result.tables.extraOnTarget.length}
                  />
                  {result.sections.map(s => (
                    <CompareRow
                      key={s.key}
                      label={t(`admin.database.compareKey_${s.key}` as TranslationKey)}
                      source={s.source}
                      target={s.target}
                      missing={s.missingOnTarget.length}
                      extra={s.extraOnTarget.length}
                    />
                  ))}
                  <CompareRow
                    label={t('admin.database.compareRows')}
                    source={result.tables.sourceRows.toLocaleString()}
                    target={result.tables.targetRows.toLocaleString()}
                    missing="—"
                    extra="—"
                  />
                </TableBody>
              </Table>
            </div>

            <DiffList title={t('admin.database.compareMissingTables')} items={result.tables.missingOnTarget} />
            <DiffList title={t('admin.database.compareExtraTables')} items={result.tables.extraOnTarget} />
            {result.sections.map(s => (
              <div key={`d-${s.key}`} className="space-y-2">
                <DiffList
                  title={`${t(`admin.database.compareKey_${s.key}` as TranslationKey)} — ${t('admin.database.compareMissing')}`}
                  items={s.missingOnTarget}
                />
                <DiffList
                  title={`${t(`admin.database.compareKey_${s.key}` as TranslationKey)} — ${t('admin.database.compareExtra')}`}
                  items={s.extraOnTarget}
                />
              </div>
            ))}
            <DiffList
              title={t('admin.database.compareMismatchedTables')}
              items={result.tables.mismatched.map(m => {
                const parts: string[] = [`rows ${m.sourceRows} → ${m.targetRows}`];
                if (m.missingColumns.length) parts.push(`-cols: ${m.missingColumns.join(',')}`);
                if (m.extraColumns.length) parts.push(`+cols: ${m.extraColumns.join(',')}`);
                for (const tm of m.typeMismatches) parts.push(`${tm.column}: ${tm.source} → ${tm.target}`);
                return `${m.table} — ${parts.join(' | ')}`;
              })}
            />
          </div>
        )}
      </div>
    </AdminPanel>
  );
}


export default function AdminDatabasePage() {
  const { t, dir } = useTranslation();

  return (
    <div dir={dir} className="space-y-6 text-start">
      <AdminPageHeader icon={Database} title={t('admin.database.title')} description={t('adminPages.dataStorage.database.description')} />

      <Tabs defaultValue="backup" dir={dir}>
        <AdminTabsList>
          <AdminTabsTrigger value="backup">
            <History className="h-4 w-4" />
            {t('admin.database.backupTab')}
          </AdminTabsTrigger>
          <AdminTabsTrigger value="migration">
            <ArrowRightLeft className="h-4 w-4" />
            {t('admin.database.migrationTab')}
          </AdminTabsTrigger>
        </AdminTabsList>

        <TabsContent value="backup" className="mt-4">
          <BackupTab />
        </TabsContent>

        <TabsContent value="migration" className="mt-4">
          <MigrationTab />
        </TabsContent>
      </Tabs>
    </div>
  );
}
