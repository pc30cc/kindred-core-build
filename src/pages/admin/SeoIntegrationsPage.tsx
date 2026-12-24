import { useEffect, useState, useCallback, type ReactNode } from 'react';
import { Radar, Link2, CheckCircle2, XCircle, Loader2, Globe2, TrendingUp, Search, LineChart, Gauge, AlertTriangle, KeyRound, RefreshCw, History } from 'lucide-react';
import { useTranslation, type TranslationKey } from '@/i18n';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent } from '@/components/ui/tabs';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { cn } from '@/lib/utils';
import { AdminPageHeader, AdminPanel, AdminTabsList, AdminTabsTrigger, StatTile, StatusPill, type Tone, type TileTone } from '@/components/admin/AdminUi';
import { LoadFailed } from '@/components/admin/LoadFailed';
import { AdminBacklinksProviderCard } from '@/features/providers/AdminBacklinksProviderCard';
import { AdminKeywordsProviderCard } from '@/features/providers/AdminKeywordsProviderCard';
import { AdminRankTrackingProviderCard } from '@/features/providers/AdminRankTrackingProviderCard';
import { AdminPerformanceProviderCard } from '@/features/providers/AdminPerformanceProviderCard';
import {
  adminGetBacklinksStats, adminListRecentBacklinkScans,
  adminGetKeywordsStats, adminListRecentKeywordRuns,
  adminGetRankTrackingStats, adminListRecentRankChecks,
  adminGetPerformanceStats, adminListRecentPerformanceAudits,
  adminGetGscPlatformConfig, adminGetGscStats, adminListRecentGscConnections,
  adminGetExplorerStats, adminListRecentExplorerLookups,
  type AdminBacklinksPlatformStats, type AdminRecentBacklinkScan,
  type AdminKeywordsPlatformStats, type AdminRecentKeywordRun,
  type AdminRankTrackingPlatformStats, type AdminRecentRankCheck,
  type AdminPerformancePlatformStats, type AdminRecentPerformanceAudit,
  type AdminGscPlatformConfig, type AdminGscPlatformStats, type AdminRecentGscConnection,
  type AdminExplorerPlatformStats, type AdminRecentExplorerLookup,
} from '@/lib/api';

const STATUS_TONE: Record<string, Tone> = {
  completed: 'success',
  active: 'success',
  running: 'info',
  processing: 'info',
  queued: 'warning',
  error: 'warning',
  failed: 'danger',
  revoked: 'danger',
  cancelled: 'neutral',
};

function RunStatus({ status }: { status: string }) {
  return (
    <StatusPill tone={STATUS_TONE[status] ?? 'neutral'} icon={status === 'failed' || status === 'revoked' ? XCircle : undefined}>
      {status}
    </StatusPill>
  );
}

type Figure = { icon: React.ElementType; tone: TileTone; value: ReactNode; label: string };

function Figures({ items, loading }: { items: Figure[]; loading: boolean }) {
  return (
    <div className={cn('grid grid-cols-2 gap-3', items.length > 4 ? 'lg:grid-cols-5' : 'xl:grid-cols-4')}>
      {items.map((f) => <StatTile key={f.label} icon={f.icon} tone={f.tone} label={f.label} value={f.value} loading={loading} />)}
    </div>
  );
}

type Column<R> = { label: string; cell: (row: R) => ReactNode; primary?: boolean; className?: string };

/** One "recent activity" list: a table on a desktop, a card per row on a phone. */
function RecentTable<R>({
  title, loading, rows, empty, columns, rowKey, onRetry,
}: { title: string; loading: boolean; /** null: not read. */ rows: R[] | null; onRetry: () => void; empty: string; columns: Column<R>[]; rowKey: (row: R) => string }) {
  const { t } = useTranslation();
  return (
    <AdminPanel icon={History} tone="neutral" title={title} flush>
      {loading ? (
        <div className="flex items-center justify-center gap-2 p-8 text-xs text-muted-foreground">
          <Loader2 className="h-3.5 w-3.5 animate-spin" /> {t('admin.seoIntegrations.loading')}
        </div>
      ) : !rows ? (
        <div className="p-4"><LoadFailed onRetry={onRetry} /></div>
      ) : rows.length === 0 ? (
        <p className="p-8 text-center text-xs text-muted-foreground">{empty}</p>
      ) : (
        <Table className="admin-table-cards text-xs">
          <TableHeader>
            <TableRow className="bg-muted/40 hover:bg-muted/40">
              {columns.map((c) => <TableHead key={c.label}>{c.label}</TableHead>)}
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((r) => (
              <TableRow key={rowKey(r)}>
                {columns.map((c) => (
                  <TableCell
                    key={c.label}
                    data-label={c.label}
                    data-primary={c.primary ? '' : undefined}
                    className={cn(c.primary ? 'font-medium text-foreground' : 'text-muted-foreground', c.className)}
                  >
                    {c.cell(r)}
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </AdminPanel>
  );
}

const when = (iso: string) => <span className="whitespace-nowrap">{new Date(iso).toLocaleString()}</span>;
const latin = (v: ReactNode) => <bdi dir="ltr" data-latin-digits="" className="max-md:[overflow-wrap:anywhere] md:block md:max-w-[240px] md:truncate">{v}</bdi>;

export default function AdminSeoIntegrationsPage() {
  const { t } = useTranslation();
  const [backlinksStats, setBacklinksStats] = useState<AdminBacklinksPlatformStats | null>(null);
  const [scans, setScans] = useState<AdminRecentBacklinkScan[] | null>(null);
  const [keywordsStats, setKeywordsStats] = useState<AdminKeywordsPlatformStats | null>(null);
  const [keywordRuns, setKeywordRuns] = useState<AdminRecentKeywordRun[] | null>(null);
  const [rankStats, setRankStats] = useState<AdminRankTrackingPlatformStats | null>(null);
  const [rankChecks, setRankChecks] = useState<AdminRecentRankCheck[] | null>(null);
  const [perfStats, setPerfStats] = useState<AdminPerformancePlatformStats | null>(null);
  const [perfAudits, setPerfAudits] = useState<AdminRecentPerformanceAudit[] | null>(null);
  const [gscConfig, setGscConfig] = useState<AdminGscPlatformConfig | null>(null);
  const [gscStats, setGscStats] = useState<AdminGscPlatformStats | null>(null);
  const [gscConnections, setGscConnections] = useState<AdminRecentGscConnection[] | null>(null);
  const [explorerStats, setExplorerStats] = useState<AdminExplorerPlatformStats | null>(null);
  const [explorerLookups, setExplorerLookups] = useState<AdminRecentExplorerLookup[] | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    // Each read stands on its own: one that failed (null) leaves the others shown.
    const read = <T,>(r: PromiseSettledResult<T>) => (r.status === 'fulfilled' ? r.value : null);
    const [
      statsRes, scansRes, kwStatsRes, kwRunsRes, rankStatsRes, rankChecksRes, perfStatsRes, perfAuditsRes,
      gscConfigRes, gscStatsRes, gscConnectionsRes, explorerStatsRes, explorerLookupsRes,
    ] = await Promise.allSettled([
      adminGetBacklinksStats(),
      adminListRecentBacklinkScans(20),
      adminGetKeywordsStats(),
      adminListRecentKeywordRuns(20),
      adminGetRankTrackingStats(),
      adminListRecentRankChecks(20),
      adminGetPerformanceStats(),
      adminListRecentPerformanceAudits(20),
      adminGetGscPlatformConfig(),
      adminGetGscStats(),
      adminListRecentGscConnections(20),
      adminGetExplorerStats(),
      adminListRecentExplorerLookups(20),
    ]);
    setBacklinksStats(read(statsRes));
    setScans(read(scansRes)?.scans ?? null);
    setKeywordsStats(read(kwStatsRes));
    setKeywordRuns(read(kwRunsRes)?.runs ?? null);
    setRankStats(read(rankStatsRes));
    setRankChecks(read(rankChecksRes)?.checks ?? null);
    setPerfStats(read(perfStatsRes));
    setPerfAudits(read(perfAuditsRes)?.audits ?? null);
    setGscConfig(read(gscConfigRes));
    setGscStats(read(gscStatsRes));
    setGscConnections(read(gscConnectionsRes)?.connections ?? null);
    setExplorerStats(read(explorerStatsRes));
    setExplorerLookups(read(explorerLookupsRes)?.lookups ?? null);
    setLoading(false);
  }, []);

  useEffect(() => { void load(); }, [load]);

  const ws = (r: { workspace_name?: string | null; workspace_id: string }) => r.workspace_name ?? <bdi dir="ltr">{r.workspace_id.slice(0, 8)}</bdi>;
  const col = (key: string) => t(`admin.seoIntegrations.${key}` as TranslationKey);
  const dash = (v: ReactNode) => v ?? '—';

  return (
    <div className="space-y-6">
      <AdminPageHeader
        icon={Radar}
        title={t('admin.seoIntegrations.title')}
        description={t('admin.seoIntegrations.subtitle')}
        meta={gscConfig
          ? <StatusPill tone={gscConfig.configured ? 'success' : 'warning'} icon={gscConfig.configured ? CheckCircle2 : AlertTriangle}>
              {gscConfig.configured ? t('adminPages.aiMapSeo.seo.gscReady') : t('adminPages.aiMapSeo.seo.gscMissing')}
            </StatusPill>
          : undefined}
        actions={(
          <Button variant="outline" onClick={() => void load()} disabled={loading}>
            <RefreshCw className={cn('h-4 w-4 me-2', loading && 'animate-spin')} />{t('adminPages.aiMapSeo.map.refresh')}
          </Button>
        )}
      />

      <Tabs defaultValue="backlinks" className="space-y-5">
        <AdminTabsList>
          <AdminTabsTrigger value="backlinks"><Link2 className="h-4 w-4" />{t('admin.seoIntegrations.backlinksSection')}</AdminTabsTrigger>
          <AdminTabsTrigger value="keywords"><Search className="h-4 w-4" />{t('admin.seoIntegrations.keywordsSection')}</AdminTabsTrigger>
          <AdminTabsTrigger value="rank"><LineChart className="h-4 w-4" />{t('admin.seoIntegrations.rankTrackingSection')}</AdminTabsTrigger>
          <AdminTabsTrigger value="performance"><Gauge className="h-4 w-4" />{t('admin.seoIntegrations.performanceSection')}</AdminTabsTrigger>
          <AdminTabsTrigger value="gsc"><TrendingUp className="h-4 w-4" />{t('admin.seoIntegrations.gscSection')}</AdminTabsTrigger>
          <AdminTabsTrigger value="explorer"><Globe2 className="h-4 w-4" />{t('admin.seoIntegrations.explorerSection')}</AdminTabsTrigger>
        </AdminTabsList>

        {/* ─── Backlinks ─────────────────────────────────────────────── */}
        <TabsContent value="backlinks" className="mt-0 space-y-5">
          <Figures loading={loading} items={[
            { icon: Link2, tone: 'info', value: backlinksStats?.totalScans ?? '—', label: t('admin.seoIntegrations.stats.totalScans') },
            { icon: CheckCircle2, tone: 'success', value: backlinksStats?.completedScans ?? '—', label: t('admin.seoIntegrations.stats.completedScans') },
            { icon: Loader2, tone: 'sky', value: backlinksStats?.runningScans ?? '—', label: t('admin.seoIntegrations.stats.runningScans') },
            { icon: Globe2, tone: 'violet', value: backlinksStats?.workspacesUsed ?? '—', label: t('admin.seoIntegrations.stats.workspacesUsed') },
          ]} />
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            <AdminBacklinksProviderCard />
          </div>
          <RecentTable<AdminRecentBacklinkScan>
            title={t('admin.seoIntegrations.recentScans')} loading={loading} onRetry={() => void load()} rows={scans} rowKey={(r) => r.id}
            empty={t('admin.seoIntegrations.noScans')}
            columns={[
              { label: col('columnWorkspace'), primary: true, cell: ws },
              { label: col('columnTarget'), cell: (r) => latin(r.target_url) },
              { label: col('columnStatus'), cell: (r) => <RunStatus status={r.status} /> },
              { label: col('columnBacklinks'), className: 'tabular-nums text-foreground', cell: (r) => dash(r.total_backlinks) },
              { label: col('columnDate'), cell: (r) => when(r.created_at) },
            ]}
          />
        </TabsContent>

        {/* ─── Keyword Research ──────────────────────────────────────── */}
        <TabsContent value="keywords" className="mt-0 space-y-5">
          <Figures loading={loading} items={[
            { icon: Search, tone: 'info', value: keywordsStats?.totalRuns ?? '—', label: t('admin.seoIntegrations.keywordsStats.totalRuns') },
            { icon: CheckCircle2, tone: 'success', value: keywordsStats?.completedRuns ?? '—', label: t('admin.seoIntegrations.keywordsStats.completedRuns') },
            { icon: Loader2, tone: 'sky', value: keywordsStats?.runningRuns ?? '—', label: t('admin.seoIntegrations.keywordsStats.runningRuns') },
            { icon: Globe2, tone: 'violet', value: keywordsStats?.workspacesUsed ?? '—', label: t('admin.seoIntegrations.keywordsStats.workspacesUsed') },
            { icon: TrendingUp, tone: 'warning', value: keywordsStats?.totalKeywordsLookedUp ?? '—', label: t('admin.seoIntegrations.keywordsStats.totalKeywordsLookedUp') },
          ]} />
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            <AdminKeywordsProviderCard />
          </div>
          <RecentTable<AdminRecentKeywordRun>
            title={t('admin.seoIntegrations.recentKeywordRuns')} loading={loading} onRetry={() => void load()} rows={keywordRuns} rowKey={(r) => r.id}
            empty={t('admin.seoIntegrations.noKeywordRuns')}
            columns={[
              { label: col('columnWorkspace'), primary: true, cell: ws },
              { label: col('columnSeeds'), cell: (r) => <span className="max-md:[overflow-wrap:anywhere] md:block md:max-w-[240px] md:truncate">{r.seed_keywords.join(', ')}</span> },
              { label: col('columnStatus'), cell: (r) => <RunStatus status={r.status} /> },
              { label: col('columnKeywordsFound'), className: 'tabular-nums text-foreground', cell: (r) => dash(r.total_keywords) },
              { label: col('columnDate'), cell: (r) => when(r.created_at) },
            ]}
          />
        </TabsContent>

        {/* ─── Rank Tracking ─────────────────────────────────────────── */}
        <TabsContent value="rank" className="mt-0 space-y-5">
          <Figures loading={loading} items={[
            { icon: LineChart, tone: 'info', value: rankStats?.totalTrackedKeywords ?? '—', label: t('admin.seoIntegrations.rankTrackingStats.totalTracked') },
            { icon: CheckCircle2, tone: 'success', value: rankStats?.activeTrackedKeywords ?? '—', label: t('admin.seoIntegrations.rankTrackingStats.activeTracked') },
            { icon: Globe2, tone: 'violet', value: rankStats?.workspacesUsed ?? '—', label: t('admin.seoIntegrations.rankTrackingStats.workspacesUsed') },
            { icon: TrendingUp, tone: 'warning', value: rankStats?.checksLast24h ?? '—', label: t('admin.seoIntegrations.rankTrackingStats.checksLast24h') },
          ]} />
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            <AdminRankTrackingProviderCard />
          </div>
          <RecentTable<AdminRecentRankCheck>
            title={t('admin.seoIntegrations.recentRankChecks')} loading={loading} onRetry={() => void load()} rows={rankChecks} rowKey={(r) => r.id}
            empty={t('admin.seoIntegrations.noRankChecks')}
            columns={[
              { label: col('columnWorkspace'), primary: true, cell: ws },
              { label: col('columnKeyword'), cell: (r) => r.keyword },
              { label: col('columnPosition'), className: 'tabular-nums text-foreground', cell: (r) => dash(r.position) },
              { label: col('columnChecked'), cell: (r) => when(r.checked_at) },
            ]}
          />
        </TabsContent>

        {/* ─── Performance ────────────────────────────────────────────── */}
        <TabsContent value="performance" className="mt-0 space-y-5">
          <Figures loading={loading} items={[
            { icon: Gauge, tone: 'info', value: perfStats?.totalAudits ?? '—', label: t('admin.seoIntegrations.performanceStats.totalAudits') },
            { icon: CheckCircle2, tone: 'success', value: perfStats?.completedAudits ?? '—', label: t('admin.seoIntegrations.performanceStats.completedAudits') },
            { icon: Globe2, tone: 'violet', value: perfStats?.workspacesUsed ?? '—', label: t('admin.seoIntegrations.performanceStats.workspacesUsed') },
            { icon: TrendingUp, tone: 'warning', value: perfStats?.totalPagesAudited ?? '—', label: t('admin.seoIntegrations.performanceStats.totalPagesAudited') },
          ]} />
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            <AdminPerformanceProviderCard />
          </div>
          <RecentTable<AdminRecentPerformanceAudit>
            title={t('admin.seoIntegrations.recentPerformanceAudits')} loading={loading} onRetry={() => void load()} rows={perfAudits} rowKey={(r) => r.id}
            empty={t('admin.seoIntegrations.noPerformanceAudits')}
            columns={[
              { label: col('columnWorkspace'), primary: true, cell: ws },
              { label: col('columnStatus'), cell: (r) => <RunStatus status={r.status} /> },
              { label: col('columnPagesAudited'), className: 'tabular-nums text-foreground', cell: (r) => dash(r.pages_audited) },
              { label: col('columnDate'), cell: (r) => when(r.created_at) },
            ]}
          />
        </TabsContent>

        {/* ─── GSC Insights ──────────────────────────────────────────── */}
        <TabsContent value="gsc" className="mt-0 space-y-5">
          {gscConfig && (
            <div className={cn('flex items-start gap-3 rounded-xl border p-4 shadow-sm', gscConfig.configured ? 'border-success/30 bg-success/5' : 'border-warning/40 bg-warning/5')}>
              <div className={cn('mt-0.5 shrink-0 rounded-lg p-2', gscConfig.configured ? 'bg-success/10 text-success' : 'bg-warning/15 text-warning')}>
                {gscConfig.configured ? <CheckCircle2 className="h-4 w-4" /> : <AlertTriangle className="h-4 w-4" />}
              </div>
              <div className="min-w-0 space-y-1">
                <p className="text-sm font-medium text-foreground">
                  {gscConfig.configured ? t('admin.seoIntegrations.gsc.configuredTitle') : t('admin.seoIntegrations.gsc.notConfiguredTitle')}
                </p>
                <p className="text-xs text-muted-foreground">{t('admin.seoIntegrations.gsc.description')}</p>
                {!gscConfig.configured && (
                  <div className="mt-2 flex flex-wrap gap-1.5" dir="ltr">
                    {['GOOGLE_OAUTH_CLIENT_ID', 'GOOGLE_OAUTH_CLIENT_SECRET', 'GOOGLE_OAUTH_REDIRECT_URI'].map((name) => (
                      <span key={name} className="inline-flex max-w-full items-center gap-1 rounded-md border bg-card px-1.5 py-0.5 font-mono text-[10px] [overflow-wrap:anywhere]">
                        <KeyRound className="h-2.5 w-2.5 shrink-0" />{name}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
          <Figures loading={loading} items={[
            { icon: Link2, tone: 'info', value: gscStats?.activeConnections ?? '—', label: t('admin.seoIntegrations.gscStats.activeConnections') },
            { icon: Globe2, tone: 'violet', value: gscStats?.totalPropertiesLinked ?? '—', label: t('admin.seoIntegrations.gscStats.propertiesLinked') },
            { icon: XCircle, tone: 'danger', value: gscStats?.revokedConnections ?? '—', label: t('admin.seoIntegrations.gscStats.revokedConnections') },
            { icon: AlertTriangle, tone: 'warning', value: gscStats?.errorConnections ?? '—', label: t('admin.seoIntegrations.gscStats.errorConnections') },
          ]} />
          <RecentTable<AdminRecentGscConnection>
            title={t('admin.seoIntegrations.recentGscConnections')} loading={loading} onRetry={() => void load()} rows={gscConnections} rowKey={(c) => `${c.workspace_id}-${c.created_at}`}
            empty={t('admin.seoIntegrations.noGscConnections')}
            columns={[
              { label: col('columnWorkspace'), primary: true, cell: ws },
              { label: col('columnGoogleAccount'), cell: (c) => (c.google_account_email ? latin(c.google_account_email) : '—') },
              { label: col('columnStatus'), cell: (c) => <RunStatus status={c.status} /> },
              { label: col('columnProperties'), className: 'tabular-nums text-foreground', cell: (c) => c.properties_linked },
              { label: col('columnDate'), cell: (c) => when(c.created_at) },
            ]}
          />
        </TabsContent>

        {/* ─── Site Explorer ─────────────────────────────────────────── */}
        <TabsContent value="explorer" className="mt-0 space-y-5">
          <div className="flex items-start gap-3 rounded-xl border bg-muted/20 p-4">
            <div className="mt-0.5 shrink-0 rounded-lg bg-primary/10 p-2 text-primary">
              <KeyRound className="h-4 w-4" />
            </div>
            <p className="min-w-0 text-xs text-muted-foreground">{t('admin.seoIntegrations.explorer.reusesCredentials')}</p>
          </div>
          <Figures loading={loading} items={[
            { icon: Globe2, tone: 'info', value: explorerStats?.totalLookups ?? '—', label: t('admin.seoIntegrations.explorerStats.totalLookups') },
            { icon: Link2, tone: 'sky', value: explorerStats?.backlinkLookups ?? '—', label: t('admin.seoIntegrations.explorerStats.backlinkLookups') },
            { icon: Search, tone: 'success', value: explorerStats?.keywordLookups ?? '—', label: t('admin.seoIntegrations.explorerStats.keywordLookups') },
            { icon: TrendingUp, tone: 'violet', value: explorerStats?.workspacesUsed ?? '—', label: t('admin.seoIntegrations.explorerStats.workspacesUsed') },
          ]} />
          <RecentTable<AdminRecentExplorerLookup>
            title={t('admin.seoIntegrations.recentExplorerLookups')} loading={loading} onRetry={() => void load()} rows={explorerLookups} rowKey={(l) => l.id}
            empty={t('admin.seoIntegrations.noExplorerLookups')}
            columns={[
              { label: col('columnWorkspace'), primary: true, cell: ws },
              { label: col('columnTarget'), cell: (l) => latin(l.target_domain) },
              { label: col('columnKind'), cell: (l) => (
                <StatusPill tone="neutral">
                  {l.kind === 'backlinks' ? t('admin.seoIntegrations.kindBacklinks') : t('admin.seoIntegrations.kindKeywords')}
                </StatusPill>
              ) },
              { label: col('columnStatus'), cell: (l) => <RunStatus status={l.status} /> },
              { label: col('columnResults'), className: 'tabular-nums text-foreground', cell: (l) => dash(l.result_count) },
              { label: col('columnDate'), cell: (l) => when(l.created_at) },
            ]}
          />
        </TabsContent>
      </Tabs>
    </div>
  );
}
