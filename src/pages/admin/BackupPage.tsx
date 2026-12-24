/**
 * Super Admin → System / Backup & Recovery.
 *
 * Read-focused by design. The only actions exposed are "run a backup now" and
 * "verify the latest backup", both of which are queued for the host-side agent.
 * There is NO restore button: restoring production is a controlled operational
 * procedure documented in docs/BACKUP_AND_DISASTER_RECOVERY.md.
 */
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Tabs, TabsContent } from '@/components/ui/tabs';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import {
  AdminPageHeader, AdminPanel, AdminTabsList, AdminTabsTrigger, StatTile,
} from '@/components/admin/AdminUi';
import { LoadFailed } from '@/components/admin/LoadFailed';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Activity, AlertTriangle, CalendarClock, CheckCircle2, CloudUpload, Database, FlaskConical, Gauge,
  HardDriveDownload, History, ListChecks, PlayCircle, RefreshCw, ShieldCheck, Timer,
} from 'lucide-react';
import { toast } from '@/lib/toast';
import { useTranslation } from '@/i18n';
import { isolateLtr } from '@/lib/bidi';
import { useEdition } from '@/hooks/useEdition';
import {
  getBackupOverview, listBackupRuns, listRestoreDrills, requestBackupCommand,
  type BackupOverviewDto, type BackupRunDto, type RestoreDrillDto,
} from '@/lib/api';

const fmtBytes = (n: number | null | undefined) => {
  if (!n || n <= 0) return '—';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let v = n, i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i += 1; }
  return isolateLtr(`${v.toFixed(v >= 10 || i === 0 ? 0 : 1)} ${units[i]}`);
};

export default function BackupPage() {
  const { t, locale: language } = useTranslation();
  const locale = language === 'fa' ? 'fa-IR' : language === 'tr' ? 'tr-TR' : 'en-GB';
  // Iran: the Tehran clock, as before. International: the app's clock (the
  // configured time zone, else the browser's — src/lib/date.ts).
  const { isIran } = useEdition();
  const fmtTime = (v: string | null | undefined) =>
    v ? new Date(v).toLocaleString(locale, isIran ? { timeZone: 'Asia/Tehran' } : undefined) : '—';
  const fmtDuration = (s: number | null | undefined) => {
    if (s == null) return '—';
    if (s < 90) return t('admin.backup.secondsAgo' as never, { count: Math.round(s) }) as string;
    if (s < 5400) return t('admin.backup.minutesAgo' as never, { count: Math.round(s / 60) }) as string;
    if (s < 172800) return t('admin.backup.hoursAgo' as never, { count: Math.round(s / 3600) }) as string;
    return t('admin.backup.daysAgo' as never, { count: Math.round(s / 86400) }) as string;
  };

  const [loading, setLoading] = useState(true);
  const [overview, setOverview] = useState<BackupOverviewDto | null>(null);
  const [runs, setRuns] = useState<BackupRunDto[] | 'failed' | null>(null);
  const [drills, setDrills] = useState<RestoreDrillDto[] | 'failed' | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setOverview(await getBackupOverview());
    } catch (err) {
      const msg = (err as Error).message;
      toast.error(
        msg === 'backup_backend_not_deployed'
          ? (t('admin.backup.notDeployed' as never) as string)
          : (t('admin.backup.loadFailed' as never) as string),
      );
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => { void load(); }, [load]);

  const loadRuns = useCallback(async () => {
    try { setRuns((await listBackupRuns()).runs); } catch { setRuns('failed'); }
  }, []);
  const loadDrills = useCallback(async () => {
    try { setDrills((await listRestoreDrills()).drills); } catch { setDrills('failed'); }
  }, []);

  const queue = async (command: 'run_base_backup' | 'run_logical_backup' | 'verify_latest_backup') => {
    setBusy(command);
    try {
      await requestBackupCommand(command);
      toast.success(t('admin.backup.queued' as never) as string);
    } catch {
      toast.error(t('admin.backup.queueFailed' as never) as string);
    } finally {
      setBusy(null);
    }
  };

  const healthBadge = (state: 'ok' | 'attention' | 'critical' | undefined) => {
    if (state === 'ok') return <Badge variant="secondary" className="gap-1"><CheckCircle2 className="h-3 w-3" />{t('admin.backup.health.ok' as never) as string}</Badge>;
    if (state === 'attention') return <Badge variant="outline" className="gap-1"><AlertTriangle className="h-3 w-3" />{t('admin.backup.health.attention' as never) as string}</Badge>;
    return <Badge variant="destructive" className="gap-1"><AlertTriangle className="h-3 w-3" />{t('admin.backup.health.critical' as never) as string}</Badge>;
  };

  const kindLabel = (k: string) => t(`admin.backup.kind.${k}` as never) as string;

  /**
   * Readiness badge. "Healthy" is never the same as "proven": only a recorded
   * drill or verification turns a pillar green.
   */
  const readinessBadge = (state: 'verified' | 'pending' | 'not_tested' | 'failed' | undefined) => {
    const label = t(`admin.backup.readinessState.${state ?? 'not_tested'}` as never) as string;
    if (state === 'verified') return <Badge variant="secondary" className="gap-1"><CheckCircle2 className="h-3 w-3" />{label}</Badge>;
    if (state === 'failed') return <Badge variant="destructive">{label}</Badge>;
    return <Badge variant="outline">{label}</Badge>;
  };

  if (loading && !overview) {
    return (
      <div className="space-y-6">
        <Skeleton className="h-11 w-72" />
        <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
          {[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-28 rounded-xl" />)}
        </div>
        <Skeleton className="h-64 rounded-xl" />
      </div>
    );
  }

  const wal = overview?.wal ?? null;
  const lastDrill = overview?.lastDrills?.[0];
  const row = (label: string, value: ReactNode, key?: string) => (
    <div key={key} className="flex min-w-0 items-start justify-between gap-3 border-b py-2 text-sm last:border-0">
      <span className="min-w-0 text-muted-foreground">{label}</span>
      <span className="min-w-0 text-end [overflow-wrap:anywhere]">{value}</span>
    </div>
  );

  return (
    <div className="space-y-6">
      <AdminPageHeader
        icon={ShieldCheck}
        title={t('admin.backup.title' as never) as string}
        description={t('admin.backup.description' as never) as string}
        meta={overview ? healthBadge(overview.health) : undefined}
        actions={(
          <Button variant="outline" size="sm" className="gap-2" onClick={() => void load()} disabled={loading}>
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            {t('adminPages.dataStorage.refresh')}
          </Button>
        )}
      />

      {/* Alerts */}
      {overview && overview.alerts.length > 0 && (
        <AdminPanel icon={AlertTriangle} tone="danger" title={t('admin.backup.alertsTitle' as never) as string} className="border-destructive/40">
          <div className="space-y-2">
            {overview.alerts.map((a, idx) => (
              <div key={`${a.code}-${idx}`} className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
                <Badge variant={a.severity === 'critical' ? 'destructive' : 'outline'}>{kindLabel(a.scope)}</Badge>
                <span className="min-w-0">{t(`admin.backup.alert.${a.code}` as never) as string}</span>
                {a.detail && <span className="min-w-0 text-muted-foreground [overflow-wrap:anywhere]">({a.detail})</span>}
              </div>
            ))}
          </div>
        </AdminPanel>
      )}

      {/* Recovery objectives */}
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <StatTile
          icon={Timer}
          tone="info"
          label={t('admin.backup.rpo' as never) as string}
          value={fmtDuration(overview?.pitr.rpo_actual_seconds ?? null)}
          hint={`${t('admin.backup.target' as never) as string}: ${fmtDuration(overview?.pitr.rpo_target_seconds ?? null)}`}
        />
        <StatTile
          icon={History}
          tone="violet"
          label={t('admin.backup.pitrWindow' as never) as string}
          value={<span className="text-sm font-semibold">{fmtTime(overview?.pitr.window_start)}</span>}
          hint={`→ ${fmtTime(overview?.pitr.window_end)}`}
        />
        <StatTile
          icon={Activity}
          tone={wal?.failed_count ? 'warning' : 'success'}
          label={t('admin.backup.walHealth' as never) as string}
          value={<span className="text-sm font-semibold" dir="ltr">{wal ? `${wal.archive_mode} · ${wal.wal_level}` : '—'}</span>}
          hint={overview && `${t('admin.backup.walArchived' as never, { count: wal?.archived_count ?? 0 }) as string}${wal?.failed_count ? ` · ${t('admin.backup.walFailed' as never, { count: wal.failed_count }) as string}` : ''}`}
        />
        <StatTile
          icon={FlaskConical}
          tone="sky"
          label={t('admin.backup.lastDrill' as never) as string}
          value={<span className="text-sm font-semibold">{fmtTime(lastDrill?.finished_at ?? null)}</span>}
          hint={lastDrill
            ? `${t(`admin.backup.drillKind.${lastDrill.drill_kind}` as never) as string} · ${t(`admin.backup.drillStatus.${lastDrill.status}` as never) as string}`
            : overview ? (t('admin.backup.drillNever' as never) as string) : undefined}
        />
      </div>

      {/* Protection readiness — the honest state of recovery, pillar by pillar. */}
      {overview && <AdminPanel
        icon={ShieldCheck}
        tone={overview.readiness?.fully_protected ? 'success' : 'warning'}
        title={t('admin.backup.readinessTitle' as never) as string}
        description={overview.readiness?.fully_protected
          ? (t('admin.backup.readinessProtected' as never) as string)
          : (t('admin.backup.readinessNotProtected' as never) as string)}
        className={overview.readiness?.fully_protected ? undefined : 'border-amber-500/40'}
      >
        <div className="grid grid-cols-2 gap-2 lg:grid-cols-5">
          {(['local_wal', 'offsite_backup', 'full_restore', 'pitr', 'object_backup'] as const).map((pillar) => (
            <div key={pillar} className="flex min-w-0 flex-col gap-2 rounded-lg border bg-muted/20 p-3">
              <div className="text-xs text-muted-foreground">{t(`admin.backup.pillar.${pillar}` as never) as string}</div>
              <div>{readinessBadge(overview.readiness?.[pillar])}</div>
            </div>
          ))}
        </div>
      </AdminPanel>}

      <div className="grid gap-6 xl:grid-cols-2">
        {/* Safe actions */}
        <AdminPanel
          icon={PlayCircle}
          title={t('admin.backup.actionsTitle' as never) as string}
          description={t('admin.backup.actionsNote' as never) as string}
        >
          <div className="grid gap-2 sm:grid-cols-3 xl:grid-cols-1 2xl:grid-cols-3">
            <Button variant="outline" className="justify-start gap-2" disabled={busy !== null} onClick={() => void queue('run_base_backup')}>
              <Database className="h-4 w-4 shrink-0" /><span className="truncate">{t('admin.backup.runBase' as never) as string}</span>
            </Button>
            <Button variant="outline" className="justify-start gap-2" disabled={busy !== null} onClick={() => void queue('run_logical_backup')}>
              <CloudUpload className="h-4 w-4 shrink-0" /><span className="truncate">{t('admin.backup.runLogical' as never) as string}</span>
            </Button>
            <Button variant="outline" className="justify-start gap-2" disabled={busy !== null} onClick={() => void queue('verify_latest_backup')}>
              <ShieldCheck className="h-4 w-4 shrink-0" /><span className="truncate">{t('admin.backup.verifyLatest' as never) as string}</span>
            </Button>
          </div>
          <p className="mt-3 text-xs text-muted-foreground">{t('adminPages.dataStorage.backup.actionsHint')}</p>
        </AdminPanel>

        {/* Recovery metrics */}
        {overview?.metrics && (
          <AdminPanel icon={Gauge} tone="violet" title={t('admin.backup.metricsTitle' as never) as string}>
            <div className="grid gap-x-6 sm:grid-cols-2">
              {([
                ['last_physical_backup_at', fmtTime(overview.metrics.last_physical_backup_at)],
                ['last_verified_physical_backup_at', fmtTime(overview.metrics.last_verified_physical_backup_at)],
                ['last_remote_wal_at', fmtTime(overview.metrics.last_remote_wal_at)],
                ['oldest_pitr_at', fmtTime(overview.metrics.oldest_pitr_at)],
                ['newest_pitr_at', fmtTime(overview.metrics.newest_pitr_at)],
                ['last_logical_backup_at', fmtTime(overview.metrics.last_logical_backup_at)],
                ['physical_backup_bytes', fmtBytes(overview.metrics.physical_backup_bytes)],
                ['object_backup_bytes', fmtBytes(overview.metrics.object_backup_bytes)],
                ['last_full_restore_drill_at', fmtTime(overview.metrics.last_full_restore_drill_at)],
                ['last_pitr_drill_at', fmtTime(overview.metrics.last_pitr_drill_at)],
                ['last_object_restore_drill_at', fmtTime(overview.metrics.last_object_restore_drill_at)],
                ['measured_restore_seconds', fmtDuration(overview.metrics.measured_restore_seconds)],
              ] as const).map(([key, value]) => row(t(`admin.backup.metric.${key}` as never) as string, value, key))}
            </div>
          </AdminPanel>
        )}
      </div>

      <Tabs defaultValue="latest" onValueChange={(v) => { if (v === 'runs') void loadRuns(); if (v === 'drills') void loadDrills(); }}>
        <AdminTabsList>
          <AdminTabsTrigger value="latest"><HardDriveDownload className="h-4 w-4" />{t('admin.backup.tabs.latest' as never) as string}</AdminTabsTrigger>
          <AdminTabsTrigger value="runs"><ListChecks className="h-4 w-4" />{t('admin.backup.tabs.runs' as never) as string}</AdminTabsTrigger>
          <AdminTabsTrigger value="drills"><FlaskConical className="h-4 w-4" />{t('admin.backup.tabs.drills' as never) as string}</AdminTabsTrigger>
        </AdminTabsList>

        <TabsContent value="latest" className="mt-4 space-y-4">
          {!overview && <LoadFailed onRetry={() => void load()} />}
          {overview?.latest.length === 0 && (
            <p className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">{t('admin.backup.noBackups' as never) as string}</p>
          )}
          <div className="grid gap-4 md:grid-cols-2">
            {(overview?.latest ?? []).map((r) => {
              const dest = overview?.destinations.find((d) => d.kind === r.kind);
              return (
                <AdminPanel
                  key={r.kind}
                  icon={HardDriveDownload}
                  tone={r.status === 'succeeded' ? 'success' : 'danger'}
                  title={kindLabel(r.kind)}
                  action={(
                    <Badge variant={r.status === 'succeeded' ? 'secondary' : 'destructive'}>
                      {t(`admin.backup.status.${r.status}` as never) as string}
                    </Badge>
                  )}
                >
                  {row(t('admin.backup.finishedAt' as never) as string, fmtTime(r.finished_at))}
                  {row(t('admin.backup.age' as never) as string, fmtDuration(r.age_seconds))}
                  {row(t('admin.backup.size' as never) as string, fmtBytes(r.bytes))}
                  {row(
                    t('admin.backup.verification' as never) as string,
                    `${t(`admin.backup.verify.${r.verification_status}` as never) as string}${r.verified_at ? ` · ${fmtTime(r.verified_at)}` : ''}`,
                  )}
                  {row(
                    t('admin.backup.destination' as never) as string,
                    <span className="inline-flex flex-wrap justify-end gap-1">
                      {dest?.offsite
                        ? <Badge variant="secondary">{t('admin.backup.offsite' as never) as string}</Badge>
                        : <Badge variant="destructive">{t('admin.backup.onServer' as never) as string}</Badge>}
                      {r.encrypted && <Badge variant="outline">{t('admin.backup.encrypted' as never) as string}</Badge>}
                    </span>,
                  )}
                  {row(t('admin.backup.lastRestoreTested' as never) as string, fmtTime(r.last_restore_tested_at))}
                </AdminPanel>
              );
            })}
          </div>
          {(overview?.schedule ?? []).length > 0 && (
            <AdminPanel icon={CalendarClock} tone="sky" title={t('admin.backup.nextScheduled' as never) as string}>
              {(overview?.schedule ?? []).map((s) => row(
                kindLabel(s.kind),
                <span>{fmtTime(s.next_run_at)}{s.cron ? <> · <bdi dir="ltr" className="font-mono text-xs">{s.cron}</bdi></> : ''}</span>,
                s.kind,
              ))}
            </AdminPanel>
          )}
        </TabsContent>

        <TabsContent value="runs" className="mt-4">
          {runs === 'failed' ? <LoadFailed onRetry={() => void loadRuns()} /> : !runs ? <Skeleton className="h-40 rounded-xl" /> : runs.length === 0
            ? <p className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">{t('admin.backup.noBackups' as never) as string}</p>
            : (
              <AdminPanel icon={ListChecks} title={t('admin.backup.tabs.runs' as never) as string} flush>
                <Table className="admin-table-cards">
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t('admin.backup.col.kind' as never) as string}</TableHead>
                      <TableHead>{t('admin.backup.col.backupId' as never) as string}</TableHead>
                      <TableHead>{t('admin.backup.col.status' as never) as string}</TableHead>
                      <TableHead>{t('admin.backup.col.finished' as never) as string}</TableHead>
                      <TableHead>{t('admin.backup.col.size' as never) as string}</TableHead>
                      <TableHead>{t('admin.backup.col.lsn' as never) as string}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {runs.map((r) => (
                      <TableRow key={r.id}>
                        <TableCell data-primary data-label={t('admin.backup.col.kind' as never) as string} className="font-medium">{kindLabel(r.kind)}</TableCell>
                        <TableCell data-label={t('admin.backup.col.backupId' as never) as string}>
                          <bdi dir="ltr" className="font-mono text-xs max-md:[overflow-wrap:anywhere]">{r.backup_id}</bdi>
                        </TableCell>
                        <TableCell data-label={t('admin.backup.col.status' as never) as string}>
                          <Badge variant={r.status === 'succeeded' ? 'secondary' : r.status === 'failed' ? 'destructive' : 'outline'}>
                            {t(`admin.backup.status.${r.status}` as never) as string}
                          </Badge>
                        </TableCell>
                        <TableCell data-label={t('admin.backup.col.finished' as never) as string} className="whitespace-nowrap text-xs">{fmtTime(r.finished_at)}</TableCell>
                        <TableCell data-label={t('admin.backup.col.size' as never) as string} className="tabular-nums">{fmtBytes(r.bytes)}</TableCell>
                        <TableCell data-label={t('admin.backup.col.lsn' as never) as string}>
                          <bdi dir="ltr" className="font-mono text-xs max-md:[overflow-wrap:anywhere]">{r.lsn || '—'}</bdi>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </AdminPanel>
            )}
        </TabsContent>

        <TabsContent value="drills" className="mt-4">
          {drills === 'failed' ? <LoadFailed onRetry={() => void loadDrills()} /> : !drills ? <Skeleton className="h-40 rounded-xl" /> : drills.length === 0
            ? <p className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">{t('admin.backup.drillNever' as never) as string}</p>
            : (
              <div className="grid gap-4 md:grid-cols-2">
                {drills.map((d) => (
                  <AdminPanel
                    key={d.id}
                    icon={FlaskConical}
                    tone={d.status === 'passed' ? 'success' : d.status === 'failed' ? 'danger' : 'neutral'}
                    title={t(`admin.backup.drillKind.${d.drill_kind}` as never) as string}
                    description={<>{d.environment} · {fmtTime(d.finished_at)}</>}
                    action={(
                      <Badge variant={d.status === 'passed' ? 'secondary' : d.status === 'failed' ? 'destructive' : 'outline'}>
                        {t(`admin.backup.drillStatus.${d.status}` as never) as string}
                      </Badge>
                    )}
                  >
                    {d.target_time && row(t('admin.backup.targetTime' as never) as string, fmtTime(d.target_time))}
                    {d.notes && <p className="pt-2 text-sm text-muted-foreground [overflow-wrap:anywhere]">{d.notes}</p>}
                  </AdminPanel>
                ))}
              </div>
            )}
        </TabsContent>
      </Tabs>
    </div>
  );
}
