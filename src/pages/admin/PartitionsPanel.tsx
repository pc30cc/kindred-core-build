/**
 * Super Admin → Data Retention → Partitions.
 *
 * Diagnostics plus two SAFE actions only: create missing future partitions
 * (idempotent, additive) and validate the layout. There is intentionally no
 * "drop partition" control — removing old partitions goes through the
 * retention workflow, and the dry-run preview below is the only partition
 * lifecycle surface in this phase.
 */
import { useCallback, useEffect, useState } from 'react';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { AdminPanel } from '@/components/admin/AdminUi';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { CalendarPlus, ShieldCheck, FlaskConical, RefreshCw, Layers } from 'lucide-react';
import { toast } from '@/lib/toast';
import { useTranslation, type TranslationKey } from '@/i18n';
import { isolateLtr } from '@/lib/bidi';
import {
  getPartitionDiagnostics, ensurePartitions, validatePartitionLayout, previewPartitionRetention,
  type PartitionHealthDto, type PartitionInventoryDto, type PartitionRetentionCandidateDto,
  type RetentionPolicyDto,
} from '@/lib/api';

function formatBytes(bytes: number): string {
  if (!bytes) return isolateLtr('0 B');
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  return isolateLtr(`${(bytes / 1024 ** i).toFixed(i === 0 ? 0 : 1)} ${units[i]}`);
}

const healthVariant = (h: string) => (h === 'ok' ? 'default' : h === 'attention' ? 'secondary' : 'destructive');

export default function PartitionsPanel({ policies }: { policies: RetentionPolicyDto[] }) {
  const { t } = useTranslation();
  const [loading, setLoading] = useState(true);
  const [tables, setTables] = useState<PartitionHealthDto[]>([]);
  const [partitions, setPartitions] = useState<PartitionInventoryDto[]>([]);
  const [preview, setPreview] = useState<Record<string, PartitionRetentionCandidateDto[]>>({});
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await getPartitionDiagnostics();
      setTables(data.tables);
      setPartitions(data.partitions);
    } catch {
      toast.error(t('admin.retention.partitions.loadFailed'));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => { void load(); }, [load]);

  const doEnsure = async (table?: string) => {
    setBusy(table || 'all');
    try {
      const { created } = await ensurePartitions(table);
      const names = created.flatMap((c) => c.partitions);
      toast.success(t('admin.retention.partitions.ensured' as TranslationKey, { count: names.length }));
      await load();
    } catch {
      toast.error(t('admin.retention.partitions.ensureFailed'));
    } finally { setBusy(null); }
  };

  const doValidate = async () => {
    setBusy('validate');
    try {
      const result = await validatePartitionLayout();
      setTables(result.tables);
      if (result.ok) toast.success(t('admin.retention.partitions.layoutOk'));
      else toast.error(t('admin.retention.partitions.layoutIssues' as TranslationKey, { count: result.alerts.length }));
    } catch {
      toast.error(t('admin.retention.partitions.loadFailed'));
    } finally { setBusy(null); }
  };

  const doPreview = async (parentTable: string) => {
    const policy = policies.find((p) => p.table_name === parentTable);
    if (!policy) { toast.error(t('admin.retention.partitions.noPolicy')); return; }
    // The preview names no month for a policy that is off: that is not "nothing to remove".
    if (!policy.enabled) { toast.warning(t('admin.retention.partitions.previewDisabled')); return; }
    setBusy(`preview:${parentTable}`);
    try {
      const { candidates } = await previewPartitionRetention(policy.policy_key);
      setPreview((prev) => ({ ...prev, [parentTable]: candidates }));
      if (candidates.length === 0) toast.success(t('admin.retention.partitions.previewEmpty'));
    } catch {
      toast.error(t('admin.retention.partitions.previewFailed'));
    } finally { setBusy(null); }
  };

  if (loading) return <Skeleton className="h-64 w-full rounded-xl" />;

  if (tables.length === 0) {
    return (
      <div className="rounded-xl border border-dashed bg-card p-8 text-center text-sm text-muted-foreground">
        {t('admin.retention.partitions.none')}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" disabled={busy === 'all'} onClick={() => void doEnsure()}>
          <CalendarPlus className="me-2 h-4 w-4" />{t('admin.retention.partitions.ensureAll')}
        </Button>
        <Button size="sm" variant="outline" disabled={busy === 'validate'} onClick={() => void doValidate()}>
          <ShieldCheck className="me-2 h-4 w-4" />{t('admin.retention.partitions.validate')}
        </Button>
        <Button size="sm" variant="ghost" onClick={() => void load()}>
          <RefreshCw className="me-2 h-4 w-4" />{t('admin.retention.partitions.refresh')}
        </Button>
      </div>

      {tables.map((tbl) => {
        const rows = partitions.filter((p) => p.parent_table === tbl.parent_table);
        const candidates = preview[tbl.parent_table];
        const policy = policies.find((p) => p.table_name === tbl.parent_table);
        const healthTone = tbl.health === 'ok' ? 'success' : tbl.health === 'attention' ? 'warning' : 'danger';
        return (
          <AdminPanel
            key={tbl.parent_table}
            icon={Layers}
            tone={healthTone}
            title={(
              <span className="flex min-w-0 flex-wrap items-center gap-2">
                <code dir="ltr" className="text-sm [overflow-wrap:anywhere]">{tbl.parent_table}</code>
                <Badge variant={healthVariant(tbl.health)}>
                  {t(`admin.retention.partitions.health.${tbl.health}` as TranslationKey)}
                </Badge>
              </span>
            )}
            description={t('admin.retention.partitions.summary' as TranslationKey, {
              key: tbl.partition_key,
              count: tbl.partition_count,
              rows: tbl.total_rows,
              size: formatBytes(tbl.total_bytes),
            })}
            action={(
              <>
                <Button size="sm" variant="outline" disabled={busy === tbl.parent_table}
                  onClick={() => void doEnsure(tbl.parent_table)}>
                  <CalendarPlus className="me-2 h-4 w-4" />{t('admin.retention.partitions.ensureOne')}
                </Button>
                {policy && (
                  <Button size="sm" variant="outline" disabled={busy === `preview:${tbl.parent_table}`}
                    onClick={() => void doPreview(tbl.parent_table)}>
                    <FlaskConical className="me-2 h-4 w-4" />{t('admin.retention.partitions.dryRun')}
                  </Button>
                )}
              </>
            )}
          >
            <div className="space-y-4">
              <dl className="grid grid-cols-1 gap-3 rounded-lg border bg-muted/20 p-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
                <div>
                  <dt className="text-xs text-muted-foreground">{t('admin.retention.partitions.current')}</dt>
                  <dd dir="ltr" className="text-start font-mono text-xs [overflow-wrap:anywhere] rtl:text-end">{tbl.current_partition || '—'}</dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">{t('admin.retention.partitions.next')}</dt>
                  <dd>
                    <Badge variant={tbl.next_partition_ready ? 'default' : 'destructive'}>
                      {tbl.next_partition_ready
                        ? t('admin.retention.partitions.ready')
                        : t('admin.retention.partitions.notReady')}
                    </Badge>
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">{t('admin.retention.partitions.oldest')}</dt>
                  <dd dir="ltr" className="text-start font-mono text-xs [overflow-wrap:anywhere] rtl:text-end">{tbl.oldest_partition || '—'}</dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">{t('admin.retention.partitions.newest')}</dt>
                  <dd dir="ltr" className="text-start font-mono text-xs [overflow-wrap:anywhere] rtl:text-end">{tbl.newest_partition || '—'}</dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">{t('admin.retention.partitions.largest')}</dt>
                  <dd dir="ltr" className="text-start font-mono text-xs [overflow-wrap:anywhere] rtl:text-end">{tbl.largest_partition || '—'} ({formatBytes(tbl.largest_bytes)})</dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">{t('admin.retention.partitions.defaultRows')}</dt>
                  <dd className={tbl.default_rows > 0 ? 'font-semibold text-destructive' : ''}>{tbl.default_rows}</dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">{t('admin.retention.partitions.policy')}</dt>
                  <dd className="text-xs [overflow-wrap:anywhere]">{policy ? policy.policy_key : '—'}</dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">{t('admin.retention.partitions.cleanup')}</dt>
                  <dd className="text-xs">
                    {policy?.enabled
                      ? t('admin.retention.partitions.cleanupEnabled')
                      : t('admin.retention.partitions.cleanupDisabled')}
                  </dd>
                </div>
              </dl>

              {tbl.issues.length > 0 && (
                <ul className="list-inside list-disc rounded-md border border-destructive/40 bg-destructive/5 p-3 text-xs text-destructive">
                  {tbl.issues.map((code) => (
                    <li key={code}>{t(`admin.retention.partitions.issues.${code}` as TranslationKey)}</li>
                  ))}
                </ul>
              )}

              {candidates && candidates.length > 0 && (
                <div className="rounded-md border border-border/60 p-3 text-xs">
                  <div className="mb-2 font-medium">{t('admin.retention.partitions.previewTitle')}</div>
                  <ul className="space-y-1">
                    {candidates.map((c) => (
                      <li key={c.partition_name} dir="ltr" className="text-start font-mono [overflow-wrap:anywhere]">
                        {c.partition_name} — {c.est_rows} · {formatBytes(c.est_bytes)}
                      </li>
                    ))}
                  </ul>
                  <p className="mt-2 text-muted-foreground">{t('admin.retention.partitions.previewNote')}</p>
                </div>
              )}

              <div className="-mx-4 border-t sm:-mx-5">
                <Table className="admin-table-cards">
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t('admin.retention.partitions.columns.partition')}</TableHead>
                      <TableHead>{t('admin.retention.partitions.columns.range')}</TableHead>
                      <TableHead>{t('admin.retention.partitions.columns.rows')}</TableHead>
                      <TableHead>{t('admin.retention.partitions.columns.size')}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {rows.map((p) => (
                      <TableRow key={p.partition_name}>
                        <TableCell data-primary data-label={t('admin.retention.partitions.columns.partition')}>
                          <span className="inline-flex flex-wrap items-center gap-2">
                            <bdi dir="ltr" className="font-mono text-xs max-md:[overflow-wrap:anywhere]">{p.partition_name}</bdi>
                            {p.is_default && <Badge variant="outline">DEFAULT</Badge>}
                          </span>
                        </TableCell>
                        <TableCell data-label={t('admin.retention.partitions.columns.range')} className="text-xs text-muted-foreground">
                          {p.is_default
                            ? t('admin.retention.partitions.catchAll')
                            : <bdi dir="ltr">{`${p.range_start?.slice(0, 10)} → ${p.range_end?.slice(0, 10)}`}</bdi>}
                        </TableCell>
                        <TableCell data-label={t('admin.retention.partitions.columns.rows')} className="tabular-nums">{p.est_rows}</TableCell>
                        <TableCell data-label={t('admin.retention.partitions.columns.size')} className="tabular-nums">{formatBytes(p.total_bytes)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </div>
          </AdminPanel>
        );
      })}
    </div>
  );
}
