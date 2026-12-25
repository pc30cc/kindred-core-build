/**
 * Super Admin → System / Data Retention.
 *
 * Read-only for permanent (financial/core) policies: the Edit/Run controls
 * are not even rendered for them, and the server refuses the request anyway
 * (server/services/retention/retentionService.ts) — the UI is the last line
 * of defence here, never the only one.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Tabs, TabsContent } from '@/components/ui/tabs';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import {
  AdminPageHeader, AdminPanel, AdminTabsList, AdminTabsTrigger, StatTile,
} from '@/components/admin/AdminUi';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import {
  ShieldCheck, Play, FlaskConical, Pencil, RefreshCw, Database, Archive, ListChecks, History, Layers, Lock, ToggleRight, FolderTree,
} from 'lucide-react';
import { toast } from '@/lib/toast';
import { useTranslation, type TranslationKey } from '@/i18n';
import {
  listRetentionPolicies, listRetentionRuns, runRetentionPolicy, updateRetentionPolicy,
  getSeoStorageMetrics, runSeoStorageBackfill,
  type RetentionPolicyDto, type RetentionRunDto,
} from '@/lib/api';
import PartitionsPanel from './PartitionsPanel';

const PROTECTED_CATEGORIES = new Set(['financial', 'core']);
const isProtected = (p: RetentionPolicyDto) => PROTECTED_CATEGORIES.has(p.category) || p.retention_mode === 'permanent';

export default function RetentionPage() {
  const { t } = useTranslation();
  const [loading, setLoading] = useState(true);
  const [policies, setPolicies] = useState<RetentionPolicyDto[]>([]);
  const [archiveAdapter, setArchiveAdapter] = useState<string>('unavailable');
  const [runs, setRuns] = useState<RetentionRunDto[]>([]);
  const [metrics, setMetrics] = useState<Record<string, number> | null>(null);
  const [editing, setEditing] = useState<RetentionPolicyDto | null>(null);
  const [confirming, setConfirming] = useState<RetentionPolicyDto | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const { policies: list, archiveAdapter: adapter } = await listRetentionPolicies();
      setPolicies(list);
      setArchiveAdapter(adapter);
    } catch (err) {
      const msg = (err as Error).message;
      toast.error(msg === 'retention_backend_not_deployed' ? t('admin.retention.notDeployed' as TranslationKey) : t('admin.retention.loadFailed' as TranslationKey));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => { void load(); }, [load]);

  const loadRuns = useCallback(async () => {
    try { setRuns((await listRetentionRuns()).runs); } catch { /* surfaced by the policies load */ }
  }, []);

  const loadMetrics = useCallback(async () => {
    try { setMetrics((await getSeoStorageMetrics()).metrics as Record<string, number>); } catch { /* optional panel */ }
  }, []);

  const doRun = async (policy: RetentionPolicyDto, dryRun: boolean) => {
    setBusy(policy.policy_key);
    try {
      const { outcome } = await runRetentionPolicy(policy.policy_key, dryRun);
      // The answer is a 200 whatever became of the run: its status says it.
      const description = outcome.error ?? undefined;
      if (outcome.status === 'skipped') toast.warning(t('admin.retention.runSkipped'));
      else if (outcome.status === 'partial' && !dryRun) toast.warning(t('admin.retention.runPartial', { deleted: outcome.rowsDeleted }), { description });
      else if (outcome.status !== 'completed') toast.error(t('admin.retention.runFailed'), { description });
      else if (dryRun) toast.success(t('admin.retention.dryRunDone' as TranslationKey, { matched: outcome.rowsMatched }));
      else toast.success(t('admin.retention.runDone' as TranslationKey, { deleted: outcome.rowsDeleted }));
      await Promise.all([load(), loadRuns()]);
    } catch {
      toast.error(t('admin.retention.runFailed' as TranslationKey));
    } finally {
      setBusy(null);
      setConfirming(null);
    }
  };

  const windowLabel = (p: RetentionPolicyDto) => {
    if (p.retention_mode === 'permanent') return '—';
    if (p.retention_mode === 'latest_n_runs') return t('admin.retention.keepRuns' as TranslationKey, { count: p.keep_last_n ?? 0 });
    const days = p.retention_mode === 'archive_then_delete' ? p.archive_after_days : p.hot_retention_days;
    return t('admin.retention.days' as TranslationKey, { count: days ?? 0 });
  };

  const grouped = useMemo(() => {
    const map = new Map<string, RetentionPolicyDto[]>();
    for (const p of policies) {
      const arr = map.get(p.category) || [];
      arr.push(p);
      map.set(p.category, arr);
    }
    return Array.from(map.entries());
  }, [policies]);

  const protectedCount = policies.filter(isProtected).length;
  const enabledCount = policies.filter((p) => !isProtected(p) && p.enabled).length;
  const col = (k: string) => t(`admin.retention.columns.${k}` as TranslationKey) as string;

  return (
    <div className="space-y-6">
      <AdminPageHeader
        icon={ShieldCheck}
        title={t('admin.retention.title' as TranslationKey)}
        description={t('admin.retention.description' as TranslationKey)}
        actions={(
          <Button variant="outline" size="sm" className="gap-2" onClick={() => void load()}>
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />{t('admin.retention.actions.history' as TranslationKey)}
          </Button>
        )}
      />

      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <StatTile icon={ListChecks} label={t('adminPages.dataStorage.retention.policies')} value={policies.length} loading={loading} />
        <StatTile icon={ToggleRight} tone="success" label={t('adminPages.dataStorage.retention.enabled')} value={enabledCount} loading={loading} />
        <StatTile icon={Lock} tone="violet" label={t('adminPages.dataStorage.retention.protected')} value={protectedCount} loading={loading} />
        <StatTile
          icon={Archive}
          tone={archiveAdapter === 'unavailable' ? 'neutral' : 'sky'}
          label={t('admin.retention.archiveAdapter' as TranslationKey)}
          value={archiveAdapter === 'unavailable'
            ? <span className="text-sm font-medium text-muted-foreground">{t('admin.retention.archiveUnavailable' as TranslationKey)}</span>
            : <bdi dir="ltr" className="font-mono text-base">{archiveAdapter}</bdi>}
          loading={loading}
        />
      </div>

      <Tabs defaultValue="policies" onValueChange={(v) => { if (v === 'runs') void loadRuns(); if (v === 'seo') void loadMetrics(); }}>
        <AdminTabsList>
          <AdminTabsTrigger value="policies"><ListChecks className="h-4 w-4" />{t('admin.retention.tabs.policies' as TranslationKey)}</AdminTabsTrigger>
          <AdminTabsTrigger value="runs"><History className="h-4 w-4" />{t('admin.retention.tabs.runs' as TranslationKey)}</AdminTabsTrigger>
          <AdminTabsTrigger value="partitions"><Layers className="h-4 w-4" />{t('admin.retention.tabs.partitions' as TranslationKey)}</AdminTabsTrigger>
          <AdminTabsTrigger value="seo"><Database className="h-4 w-4" />{t('admin.retention.tabs.seoStorage' as TranslationKey)}</AdminTabsTrigger>
        </AdminTabsList>

        <TabsContent value="partitions" className="mt-4">
          <PartitionsPanel policies={policies} />
        </TabsContent>

        <TabsContent value="policies" className="mt-4 space-y-4">
          {loading && <Skeleton className="h-64 w-full rounded-xl" />}
          {!loading && grouped.map(([category, items]) => (
            <AdminPanel
              key={category}
              icon={PROTECTED_CATEGORIES.has(category) ? Lock : FolderTree}
              tone={PROTECTED_CATEGORIES.has(category) ? 'violet' : 'info'}
              title={t(`admin.retention.categories.${category}` as TranslationKey)}
              action={<Badge variant="outline" className="tabular-nums">{items.length}</Badge>}
              flush
            >
              <Table className="admin-table-cards">
                <TableHeader>
                  <TableRow>
                    <TableHead>{col('policy')}</TableHead>
                    <TableHead>{col('table')}</TableHead>
                    <TableHead>{col('mode')}</TableHead>
                    <TableHead>{col('window')}</TableHead>
                    <TableHead>{col('enabled')}</TableHead>
                    <TableHead>{col('lastRun')}</TableHead>
                    <TableHead>{col('lastRows')}</TableHead>
                    <TableHead className="text-end">{col('actions')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {items.map((p) => (
                    <TableRow key={p.id}>
                      <TableCell data-primary data-label={col('policy')} className="font-medium">
                        <bdi dir="ltr" className="max-md:[overflow-wrap:anywhere]">{p.policy_key}</bdi>
                      </TableCell>
                      <TableCell data-label={col('table')}><code dir="ltr" className="rounded bg-muted px-1.5 py-0.5 text-xs max-md:[overflow-wrap:anywhere]">{p.table_name}</code></TableCell>
                      <TableCell data-label={col('mode')}>{t(`admin.retention.modes.${p.retention_mode}` as TranslationKey)}</TableCell>
                      <TableCell data-label={col('window')} className="tabular-nums">{windowLabel(p)}</TableCell>
                      <TableCell data-label={col('enabled')}>
                        {isProtected(p)
                          ? <Badge variant="secondary" className="gap-1" title={t('admin.retention.protectedHint' as TranslationKey)}><Lock className="h-3 w-3" />{t('admin.retention.protected' as TranslationKey)}</Badge>
                          : <Badge variant={p.enabled ? 'default' : 'outline'}>{p.enabled ? '✓' : '—'}</Badge>}
                      </TableCell>
                      <TableCell data-label={col('lastRun')} className="text-xs text-muted-foreground">
                        <div className="flex flex-col items-end md:items-start">
                          <span>{p.last_run_at ? new Date(p.last_run_at).toLocaleString() : t('admin.retention.never' as TranslationKey)}</span>
                          {p.last_error && <span className="text-destructive [overflow-wrap:anywhere]">{p.last_error}</span>}
                        </div>
                      </TableCell>
                      <TableCell data-label={col('lastRows')} className="tabular-nums">{p.last_rows_deleted ?? 0}</TableCell>
                      <TableCell data-label={col('actions')} data-card-hidden={isProtected(p) ? true : undefined}>
                        {!isProtected(p) && (
                          <div className="flex justify-end gap-1">
                            <Button size="icon" variant="ghost" className="h-8 w-8" title={t('adminPages.dataStorage.edit')} aria-label={t('adminPages.dataStorage.edit')} onClick={() => setEditing(p)}><Pencil className="h-4 w-4" /></Button>
                            <Button size="icon" variant="ghost" className="h-8 w-8" title={t('adminPages.dataStorage.dryRun')} aria-label={t('adminPages.dataStorage.dryRun')} disabled={busy === p.policy_key} onClick={() => void doRun(p, true)}>
                              <FlaskConical className="h-4 w-4" />
                            </Button>
                            <Button size="icon" variant="ghost" className="h-8 w-8 hover:text-destructive" title={t('adminPages.dataStorage.runNow')} aria-label={t('adminPages.dataStorage.runNow')} disabled={busy === p.policy_key || !p.enabled} onClick={() => setConfirming(p)}>
                              <Play className="h-4 w-4" />
                            </Button>
                          </div>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </AdminPanel>
          ))}
        </TabsContent>

        <TabsContent value="runs" className="mt-4">
          <AdminPanel icon={History} title={t('admin.retention.tabs.runs' as TranslationKey)} flush>
            {runs.length === 0
              ? <p className="p-6 text-center text-sm text-muted-foreground">{t('admin.retention.noRuns' as TranslationKey)}</p>
              : (
                <Table className="admin-table-cards">
                  <TableHeader>
                    <TableRow>
                      <TableHead>{col('policy')}</TableHead>
                      <TableHead>{col('started')}</TableHead>
                      <TableHead>{col('status')}</TableHead>
                      <TableHead>{col('matched')}</TableHead>
                      <TableHead>{col('deleted')}</TableHead>
                      <TableHead>{col('archived')}</TableHead>
                      <TableHead>{col('trigger')}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {runs.map((r) => (
                      <TableRow key={r.id}>
                        <TableCell data-primary data-label={col('policy')} className="font-medium"><bdi dir="ltr" className="max-md:[overflow-wrap:anywhere]">{r.policy_key}</bdi></TableCell>
                        <TableCell data-label={col('started')} className="whitespace-nowrap text-xs">{new Date(r.started_at).toLocaleString()}</TableCell>
                        <TableCell data-label={col('status')}>
                          <div className="flex flex-wrap items-center justify-end gap-2 md:justify-start">
                            <Badge variant={r.status === 'failed' ? 'destructive' : r.status === 'completed' ? 'default' : 'secondary'}>
                              {t(`admin.retention.statuses.${r.status}` as TranslationKey)}
                            </Badge>
                            {r.dry_run && <span className="text-xs text-muted-foreground">dry-run</span>}
                          </div>
                        </TableCell>
                        <TableCell data-label={col('matched')} className="tabular-nums">{r.rows_matched}</TableCell>
                        <TableCell data-label={col('deleted')} className="tabular-nums">{r.rows_deleted}</TableCell>
                        <TableCell data-label={col('archived')} className="tabular-nums">{r.rows_archived}</TableCell>
                        <TableCell data-label={col('trigger')} className="text-xs text-muted-foreground max-md:[overflow-wrap:anywhere]">{r.triggered_by}{r.error ? ` — ${r.error}` : ''}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
          </AdminPanel>
        </TabsContent>

        <TabsContent value="seo" className="mt-4">
          <AdminPanel
            icon={Database}
            tone="sky"
            title={t('admin.retention.seo.title' as TranslationKey)}
            description={t('admin.retention.seo.description' as TranslationKey)}
            action={(
              <Button
                variant="outline"
                size="sm"
                disabled={busy === 'backfill'}
                onClick={async () => {
                  setBusy('backfill');
                  try {
                    const { result } = await runSeoStorageBackfill(25);
                    toast.success(t('admin.retention.seo.backfillDone' as TranslationKey, { crawls: result.crawlsProcessed, pages: result.observationsCreated }));
                    await loadMetrics();
                  } catch { toast.error(t('admin.retention.seo.backfillFailed' as TranslationKey)); }
                  finally { setBusy(null); }
                }}
              >
                {t('admin.retention.seo.backfill' as TranslationKey)}
              </Button>
            )}
          >
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-3 xl:grid-cols-5">
              {([
                ['seo.uniqueUrls', 'unique_urls'],
                ['seo.memberships', 'crawl_memberships'],
                ['seo.observations', 'full_observations'],
                ['seo.changed', 'changed_observations'],
                ['seo.unchanged', 'unchanged_memberships'],
                ['seo.rowsAvoided', 'rows_avoided'],
                ['seo.legacyPages', 'legacy_seo_pages'],
                ['seo.legacyLinks', 'legacy_seo_links'],
              ] as const).map(([key, metric]) => (
                <div key={metric} className="min-w-0 rounded-lg border bg-muted/20 p-3">
                  <p className="text-xs text-muted-foreground">{t(`admin.retention.${key}` as TranslationKey)}</p>
                  <p className="mt-1 text-xl font-bold tabular-nums [overflow-wrap:anywhere]">{metrics ? Number(metrics[metric] ?? 0).toLocaleString() : '—'}</p>
                </div>
              ))}
              <div className="min-w-0 rounded-lg border border-primary/30 bg-primary/5 p-3">
                <p className="text-xs text-muted-foreground">{t('admin.retention.seo.dedupRatio' as TranslationKey)}</p>
                <p className="mt-1 text-xl font-bold tabular-nums text-primary">{metrics ? `${Math.round(Number(metrics.deduplication_ratio ?? 0) * 100)}%` : '—'}</p>
              </div>
            </div>
          </AdminPanel>
        </TabsContent>
      </Tabs>

      {/* Edit dialog */}
      <Dialog open={!!editing} onOpenChange={(o) => !o && setEditing(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('admin.retention.edit.title' as TranslationKey)}</DialogTitle>
            <DialogDescription>{editing?.policy_key}</DialogDescription>
          </DialogHeader>
          {editing && <EditForm policy={editing} onDone={async () => { setEditing(null); await load(); }} />}
        </DialogContent>
      </Dialog>

      {/* Run confirmation */}
      <Dialog open={!!confirming} onOpenChange={(o) => !o && setConfirming(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('admin.retention.confirm.title' as TranslationKey)}</DialogTitle>
            <DialogDescription>{t('admin.retention.confirm.body' as TranslationKey, { table: confirming?.table_name || '' })}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirming(null)}>{t('admin.retention.actions.cancel' as TranslationKey)}</Button>
            <Button variant="destructive" onClick={() => confirming && void doRun(confirming, false)}>
              {t('admin.retention.confirm.confirm' as TranslationKey)}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function EditForm({ policy, onDone }: { policy: RetentionPolicyDto; onDone: () => void | Promise<void> }) {
  const { t } = useTranslation();
  const [enabled, setEnabled] = useState(policy.enabled);
  const [days, setDays] = useState(String(policy.hot_retention_days ?? ''));
  const [keepN, setKeepN] = useState(String(policy.keep_last_n ?? ''));
  const [batch, setBatch] = useState(String(policy.batch_size));
  const [saving, setSaving] = useState(false);

  const save = async () => {
    setSaving(true);
    try {
      const patch: Record<string, unknown> = { enabled, batch_size: Number(batch) };
      if (policy.retention_mode === 'rolling') patch.hot_retention_days = Number(days);
      if (policy.retention_mode === 'latest_n_runs') patch.keep_last_n = Number(keepN);
      if (policy.retention_mode === 'archive_then_delete') patch.archive_after_days = Number(days);
      await updateRetentionPolicy(policy.policy_key, patch);
      toast.success(t('admin.retention.edit.saved' as TranslationKey));
      await onDone();
    } catch {
      toast.error(t('admin.retention.edit.saveFailed' as TranslationKey));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3 rounded-lg border p-3">
        <Label>{t('admin.retention.edit.enabled' as TranslationKey)}</Label>
        <Switch checked={enabled} onCheckedChange={setEnabled} />
      </div>
      {policy.retention_mode !== 'latest_n_runs' && (
        <div className="space-y-1">
          <Label>{t('admin.retention.edit.hotRetentionDays' as TranslationKey)}</Label>
          <Input type="number" min={1} value={days} onChange={(e) => setDays(e.target.value)} dir="ltr" />
        </div>
      )}
      {policy.retention_mode === 'latest_n_runs' && (
        <div className="space-y-1">
          <Label>{t('admin.retention.edit.keepLastN' as TranslationKey)}</Label>
          <Input type="number" min={1} value={keepN} onChange={(e) => setKeepN(e.target.value)} dir="ltr" />
        </div>
      )}
      <div className="space-y-1">
        <Label>{t('admin.retention.edit.batchSize' as TranslationKey)}</Label>
        <Input type="number" min={100} max={50000} value={batch} onChange={(e) => setBatch(e.target.value)} dir="ltr" />
      </div>
      <DialogFooter>
        <Button disabled={saving} onClick={() => void save()}>{t('admin.retention.actions.save' as TranslationKey)}</Button>
      </DialogFooter>
    </div>
  );
}
