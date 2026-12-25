/**
 * SEO — GSC Insights. Unlike the other four SEO modules (which run a
 * crawl/scan/lookup against a registered site), this one has no "run": a
 * workspace connects its own Google account via OAuth, links a Search
 * Console property, and every view here just reads that property's Search
 * Analytics data live (short-TTL cached server-side — see
 * server/services/seo/gsc/index.ts).
 *
 * State machine: not connected -> connected, no property linked -> property
 * linked, browsing data. Each state gets its own screen; the six sub-nav
 * leaves (overview/performance/queries/pages/devices/opportunities) only
 * render once a property is linked.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  Link2, Unlink, Search as SearchIcon, MousePointerClick, Eye, Percent, TrendingUp,
  Smartphone, Monitor, Tablet, Globe2, Sparkles, ArrowUpRight, ArrowLeftRight, Plus,
} from 'lucide-react';
import { useTranslation, type TranslationKey } from '@/i18n';
import { useWorkspacePath } from '@/hooks/useWorkspace';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import {
  AlertDialog, AlertDialogTrigger, AlertDialogContent, AlertDialogHeader, AlertDialogTitle,
  AlertDialogDescription, AlertDialogFooter, AlertDialogCancel, AlertDialogAction,
} from '@/components/ui/alert-dialog';
import { SkeletonStats, SkeletonTable } from '@/components/common/Skeletons';
import { PlanLockedOverlay } from '@/components/plan/PlanLockedOverlay';
import { toast } from '@/lib/toast';
import {
  useGscConnection, useGscProperties, useGscAvailableSites, useStartGscOAuth, useCompleteGscOAuth,
  useDisconnectGsc, useLinkGscProperty, useUnlinkGscProperty, useSetPrimaryGscProperty,
  useGscSearchAnalytics, useGscLimits,
} from '@/hooks/useSeo';
import { SeoApiError, type SeoGscDimension, type SeoGscSearchAnalyticsRow } from '@/lib/seo-api';
import { GradientStatCard } from './SeoPage';
import { useArtCharts } from '@/themes/art/charts/useArtCharts';
import { ArtTrend } from '@/themes/art/charts/ArtTrend';
import { ArtBarList } from '@/themes/art/charts/ArtBarList';
import type { ArtChartKit } from '@/themes/art/charts/kit';
import { prettyUrl } from '@/lib/prettyUrl';
import { ADDRESS } from './address';
import { useReportFormat } from './reportFormat';
import { ReadPending } from '@/components/common/ReadPending';
import { unread } from './unread';
import { limitReached } from '../../../../shared/planLimits';
import {
  ResponsiveContainer, AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip as ReTooltip,
} from 'recharts';

function isoDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/** GSC data is typically 2-3 days behind real time; window ends 3 days ago. */
function last28DaysRange(): { startDate: string; endDate: string } {
  const end = new Date();
  end.setUTCDate(end.getUTCDate() - 3);
  const start = new Date(end);
  start.setUTCDate(start.getUTCDate() - 27);
  return { startDate: isoDate(start), endDate: isoDate(end) };
}

/** The text of an error code, or null for anything that is not one with a text. */
function gscReasonText(code: string, t: (k: TranslationKey) => string): string | null {
  if (!/^gsc_[a-z_]+$/.test(code)) return null;
  const key = `seo.gsc.errors.${code}`;
  const translated = t(key as TranslationKey);
  return translated !== key ? translated : null;
}

function gscErrorMessage(err: unknown, t: (k: TranslationKey) => string): string {
  return (err instanceof SeoApiError ? gscReasonText(err.code, t) : null) ?? t('seo.gsc.errors.generic');
}

/** Stands for a report without an answer: its skeleton, or why it was not read, with a way to read it again. */
function GscPending({ query, skeleton }: { query: { isError: boolean; error: unknown; refetch: () => unknown }; skeleton: ReactNode }) {
  const { t } = useTranslation();
  return <ReadPending query={query} skeleton={skeleton} title={gscErrorMessage(query.error, t)} />;
}

/** What the account may do with a property, in Search Console's own three levels. */
const PERMISSION_KEYS: Record<string, TranslationKey> = {
  siteOwner: 'seo.gsc.permission.owner',
  siteFullUser: 'seo.gsc.permission.full',
  siteRestrictedUser: 'seo.gsc.permission.restricted',
};

function formatCtr(v: number): string {
  return `${(v * 100).toFixed(1)}%`;
}

function formatPosition(v: number): string {
  return v.toFixed(1);
}

function formatCompact(v: number): string {
  return new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 }).format(v);
}

// ─── Entry point ──────────────────────────────────────────────────────────

export function GscInsightsSection({ workspaceId, subsectionKey }: { workspaceId: string; subsectionKey: string }) {
  return (
    <PlanLockedOverlay moduleKey="seo_gsc_insights">
      <GscInsightsInner workspaceId={workspaceId} subsectionKey={subsectionKey} />
    </PlanLockedOverlay>
  );
}

/**
 * The way back from Google's consent. The server's callback returns the
 * browser here with the code (`gsc_oauth`), which this member's own session
 * exchanges, or with the reason it failed (`gsc=error&reason=`). Either is
 * told once and leaves the address at once. True while the connect finishes.
 */
function useGscOAuthReturn(workspaceId: string): boolean {
  const { t } = useTranslation();
  const [searchParams, setSearchParams] = useSearchParams();
  const { mutateAsync: complete } = useCompleteGscOAuth(workspaceId);
  const handled = useRef<string | null>(null);
  // Its own flag: a mutation started in the mounting effect loses its observer
  // (and with it `isPending`) when StrictMode mounts the page twice.
  const [finishing, setFinishing] = useState(false);

  useEffect(() => {
    const returned = searchParams.has('gsc_oauth');
    const outcome = searchParams.get('gsc');
    if (!returned && !outcome) return;
    const key = searchParams.toString();
    if (handled.current === key) return;
    handled.current = key;

    const state = searchParams.get('state') || '';
    const code = searchParams.get('code') || '';
    const reason = searchParams.get('reason') || '';
    const next = new URLSearchParams(searchParams);
    for (const name of ['gsc_oauth', 'state', 'code', 'gsc', 'reason']) next.delete(name);
    setSearchParams(next, { replace: true });

    const failed = (failure: string) => toast.error(gscReasonText(failure, t) ?? t('seo.gsc.errors.generic'));
    if (returned) {
      setFinishing(true);
      complete({ state, code })
        .then(
          () => toast.success(t('seo.gsc.connect.connected')),
          (err: unknown) => failed(err instanceof SeoApiError ? err.code : ''),
        )
        .finally(() => setFinishing(false));
    } else if (outcome === 'connected') {
      toast.success(t('seo.gsc.connect.connected'));
    } else {
      failed(reason);
    }
  }, [searchParams, setSearchParams, complete, t]);

  return finishing;
}

function GscInsightsInner({ workspaceId, subsectionKey }: { workspaceId: string; subsectionKey: string }) {
  const finishingConnect = useGscOAuthReturn(workspaceId);
  const { t } = useTranslation();
  const connectionRead = useGscConnection(workspaceId);
  const connectionData = connectionRead.data;
  const propertiesRead = useGscProperties(workspaceId);
  const properties = propertiesRead.data?.properties || [];
  const [propertyId, setPropertyId] = useState<string | undefined>(undefined);

  useEffect(() => {
    if (propertyId && properties.some((p) => p.id === propertyId)) return;
    const primary = properties.find((p) => p.isPrimary) || properties[0];
    setPropertyId(primary?.id);
  }, [properties, propertyId]);

  if (finishingConnect) return <SkeletonStats count={4} />;
  const notRead = unread([connectionRead, propertiesRead], t('seo.errors.loadFailed'), <SkeletonStats count={4} />);
  if (notRead) return notRead;

  const connection = connectionData?.connection;

  if (!connection?.connected) {
    return (
      <GscConnectCard
        workspaceId={workspaceId}
        status={connection?.status ?? null}
        lastError={connection?.lastError ?? null}
        platformConfigured={connectionData?.platformConfigured ?? true}
      />
    );
  }

  if (properties.length === 0) {
    return <GscPropertyPicker workspaceId={workspaceId} connectionEmail={connection.googleAccountEmail} />;
  }

  const activeProperty = properties.find((p) => p.id === propertyId) || properties[0];
  if (!activeProperty) return <SkeletonStats count={4} />;

  return (
    <div className="flex flex-col gap-4">
      <GscPropertyBar
        workspaceId={workspaceId}
        properties={properties}
        activePropertyId={activeProperty.id}
        onChange={setPropertyId}
        connectionEmail={connection.googleAccountEmail}
      />
      <GscDataView workspaceId={workspaceId} propertyId={activeProperty.id} subsectionKey={subsectionKey} />
    </div>
  );
}

// ─── Connect ────────────────────────────────────────────────────────────

function GscConnectCard({
  workspaceId, status, lastError, platformConfigured,
}: { workspaceId: string; status: string | null; lastError: string | null; platformConfigured: boolean }) {
  const { t } = useTranslation();
  const startOAuth = useStartGscOAuth(workspaceId);

  const handleConnect = async () => {
    try {
      const { url } = await startOAuth.mutateAsync();
      window.location.href = url;
    } catch (err) {
      toast.error(gscErrorMessage(err, t));
    }
  };

  return (
    <Card className="overflow-hidden">
      <CardContent className="relative flex flex-col items-center justify-center gap-4 py-16 text-center">
        <div className="pointer-events-none absolute inset-x-0 top-0 h-32 bg-gradient-to-b from-primary/5 to-transparent" />
        <span className="relative flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br from-blue-500 to-indigo-600 text-white shadow-lg">
          <SearchIcon className="h-6 w-6" />
        </span>
        <div className="relative max-w-md space-y-1">
          <h3 className="text-lg font-semibold">{t('seo.gsc.connect.title')}</h3>
          <p className="text-sm text-muted-foreground">{t('seo.gsc.connect.description')}</p>
        </div>
        {status === 'revoked' && (
          <Badge variant="destructive" className="relative">{t('seo.gsc.connect.revoked')}</Badge>
        )}
        {status === 'error' && lastError && (
          <p className="relative max-w-md text-xs text-destructive">{gscReasonText(lastError, t) ?? t('seo.gsc.errors.generic')}</p>
        )}
        {!platformConfigured ? (
          <p className="relative max-w-md text-xs text-muted-foreground">{t('seo.gsc.connect.notConfigured')}</p>
        ) : (
          <Button onClick={handleConnect} disabled={startOAuth.isPending} className="relative gap-2">
            <Link2 className="h-4 w-4" />
            {startOAuth.isPending ? t('seo.gsc.connect.connecting') : t('seo.gsc.connect.cta')}
          </Button>
        )}
      </CardContent>
    </Card>
  );
}

// ─── Pick a property (first-time linking) ─────────────────────────────────

function GscPropertyPicker({ workspaceId, connectionEmail }: { workspaceId: string; connectionEmail: string | null }) {
  const { t } = useTranslation();
  const sitesRead = useGscAvailableSites(workspaceId);
  const linkProperty = useLinkGscProperty(workspaceId);
  const disconnect = useDisconnectGsc(workspaceId);
  const sites = sitesRead.data?.sites || [];

  const handleLink = async (siteUrl: string) => {
    try {
      await linkProperty.mutateAsync({ siteUrl });
      toast.success(t('seo.gsc.property.linked'));
    } catch (err) {
      toast.error(gscErrorMessage(err, t));
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('seo.gsc.pickProperty.title')}</CardTitle>
        <CardDescription>
          {t('seo.gsc.pickProperty.description')}
          {connectionEmail ? ` — ${connectionEmail}` : ''}
        </CardDescription>
      </CardHeader>
      <CardContent>
        {!sitesRead.data ? (
          <GscPending query={sitesRead} skeleton={<SkeletonTable rows={4} columns={2} />} />
        ) : sites.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('seo.gsc.pickProperty.empty')}</p>
        ) : (
          <div className="space-y-2">
            {sites.map((s) => (
              <div key={s.siteUrl} className="flex items-center justify-between rounded-lg border border-border/60 px-3 py-2.5">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium" dir="ltr">{prettyUrl(s.siteUrl)}</p>
                  {s.permissionLevel && PERMISSION_KEYS[s.permissionLevel] && (
                    <p className="text-xs text-muted-foreground">{t(PERMISSION_KEYS[s.permissionLevel])}</p>
                  )}
                </div>
                <Button size="sm" variant="outline" onClick={() => handleLink(s.siteUrl)} disabled={linkProperty.isPending}>
                  {t('seo.gsc.pickProperty.link')}
                </Button>
              </div>
            ))}
          </div>
        )}
        <div className="mt-4 border-t border-border/60 pt-4">
          <Button variant="ghost" size="sm" className="text-muted-foreground" onClick={() => disconnect.mutate(undefined, { onError: (err) => toast.error(gscErrorMessage(err, t)) })} disabled={disconnect.isPending}>
            <Unlink className="me-1.5 h-3.5 w-3.5" />{t('seo.gsc.disconnect')}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

// ─── Property switcher / manage bar ────────────────────────────────────────

function GscPropertyBar({
  workspaceId, properties, activePropertyId, onChange, connectionEmail,
}: {
  workspaceId: string;
  properties: Array<{ id: string; siteUrl: string; isPrimary: boolean }>;
  activePropertyId: string;
  onChange: (id: string) => void;
  connectionEmail: string | null;
}) {
  const { t } = useTranslation();
  const disconnect = useDisconnectGsc(workspaceId);
  const linkProperty = useLinkGscProperty(workspaceId);
  const { data: limitsData } = useGscLimits(workspaceId);
  const { data: availableData } = useGscAvailableSites(workspaceId);
  const maxProps = limitsData?.limits.seo_gsc_max_properties ?? properties.length;
  const linkedUrls = useMemo(() => new Set(properties.map((p) => p.siteUrl)), [properties]);
  // A full plan has no room for another: the one shown gives its place to the picked site.
  const full = limitReached(properties.length, maxProps);
  const linkable = (availableData?.sites || []).filter((s) => !linkedUrls.has(s.siteUrl));

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/60 bg-card px-4 py-3">
      <div className="flex min-w-0 items-center gap-2">
        <Globe2 className="h-4 w-4 shrink-0 text-muted-foreground" />
        <Select value={activePropertyId} onValueChange={onChange}>
          <SelectTrigger className="h-8 w-[240px]"><SelectValue /></SelectTrigger>
          <SelectContent>
            {properties.map((p) => (
              <SelectItem key={p.id} value={p.id}>
                {prettyUrl(p.siteUrl)}{p.isPrimary ? ` (${t('seo.gsc.property.primary')})` : ''}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {connectionEmail && <span className="hidden truncate text-xs text-muted-foreground sm:inline">{connectionEmail}</span>}
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {limitsData && linkable.length > 0 && (
          // Holds no choice of its own: a site that was not linked is not shown as picked.
          <Select
            value=""
            disabled={linkProperty.isPending}
            onValueChange={(siteUrl) => linkProperty.mutate({ siteUrl, replacePropertyId: full ? activePropertyId : undefined }, {
              onSuccess: ({ property }) => {
                if (full) onChange(property.id);
                toast.success(t('seo.gsc.property.linked'));
              },
              onError: (err) => toast.error(gscErrorMessage(err, t)),
            })}
          >
            <SelectTrigger className="h-8 w-[170px] text-xs">
              {full ? <ArrowLeftRight className="me-1 h-3 w-3" /> : <Plus className="me-1 h-3 w-3" />}
              <SelectValue placeholder={t(full ? 'seo.gsc.property.change' : 'seo.gsc.property.addAnother')} />
            </SelectTrigger>
            <SelectContent>
              {linkable.map((s) => <SelectItem key={s.siteUrl} value={s.siteUrl}>{prettyUrl(s.siteUrl)}</SelectItem>)}
            </SelectContent>
          </Select>
        )}
        <AlertDialog>
          <AlertDialogTrigger asChild>
            <Button variant="ghost" size="sm" className="h-8 text-muted-foreground hover:text-destructive" aria-label={t('seo.gsc.disconnect')} title={t('seo.gsc.disconnect')}>
              <Unlink className="h-3.5 w-3.5" />
            </Button>
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{t('seo.gsc.disconnectConfirm.title')}</AlertDialogTitle>
              <AlertDialogDescription>{t('seo.gsc.disconnectConfirm.description')}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{t('seo.gsc.disconnectConfirm.cancel')}</AlertDialogCancel>
              <AlertDialogAction onClick={() => disconnect.mutate(undefined, { onError: (err) => toast.error(gscErrorMessage(err, t)) })}>{t('seo.gsc.disconnect')}</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </div>
    </div>
  );
}

// ─── Data views ────────────────────────────────────────────────────────────

function GscDataView({ workspaceId, propertyId, subsectionKey }: { workspaceId: string; propertyId: string; subsectionKey: string }) {
  switch (subsectionKey) {
    case 'overview':
      return <GscOverview workspaceId={workspaceId} propertyId={propertyId} />;
    case 'performance':
      return <GscPerformance workspaceId={workspaceId} propertyId={propertyId} />;
    case 'queries':
      return <GscDimensionPage workspaceId={workspaceId} propertyId={propertyId} dimension="query" keyLabelKey="seo.gsc.column.query" />;
    case 'pages':
      return <GscDimensionPage workspaceId={workspaceId} propertyId={propertyId} dimension="page" keyLabelKey="seo.gsc.column.page" />;
    case 'devices':
      return <GscDevices workspaceId={workspaceId} propertyId={propertyId} />;
    case 'opportunities':
      return <GscOpportunities workspaceId={workspaceId} propertyId={propertyId} />;
    default:
      return null;
  }
}

function summarize(rows: SeoGscSearchAnalyticsRow[]) {
  const totalClicks = rows.reduce((s, r) => s + r.clicks, 0);
  const totalImpressions = rows.reduce((s, r) => s + r.impressions, 0);
  const avgCtr = totalImpressions > 0 ? totalClicks / totalImpressions : 0;
  const weightedPosition = totalImpressions > 0
    ? rows.reduce((s, r) => s + r.position * r.impressions, 0) / totalImpressions
    : 0;
  return { totalClicks, totalImpressions, avgCtr, avgPosition: weightedPosition };
}

/** What Recharts hands a custom tooltip (only the fields read here). */
type ChartTooltipProps = {
  active?: boolean;
  label?: string;
  payload?: Array<{ dataKey?: string | number; color?: string; value?: number }>;
};

function GscChartTooltip({ active, payload, label }: ChartTooltipProps) {
  const { t } = useTranslation();
  const f = useReportFormat();
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-lg border border-border/60 bg-popover px-3 py-2 shadow-lg">
      <p className="mb-1 text-xs font-medium text-foreground">{f.day(label, 'tooltip')}</p>
      {payload.map((p) => (
        <div key={p.dataKey} className="flex items-center gap-2 text-xs">
          <span className="h-2 w-2 rounded-full" style={{ backgroundColor: p.color }} />
          <span className="text-muted-foreground">{p.dataKey === 'clicks' ? t('seo.gsc.stat.clicks') : t('seo.gsc.stat.impressions')}</span>
          <span className="ms-auto font-semibold tabular-nums text-foreground">{formatCompact(p.value)}</span>
        </div>
      ))}
    </div>
  );
}

function GscTrendChart({ rows }: { rows: SeoGscSearchAnalyticsRow[] }) {
  const { t } = useTranslation();
  const f = useReportFormat();
  // Art draws clicks and impressions as two plots on one time axis (src/themes/art/charts); null in Classic.
  const art = useArtCharts();
  const data = useMemo(
    () => [...rows]
      .sort((a, b) => (a.keys[0] < b.keys[0] ? -1 : 1))
      .map((r) => ({ date: r.keys[0], clicks: r.clicks, impressions: r.impressions })),
    [rows],
  );
  if (art) return <GscArtTrend rows={rows} kit={art} />;
  return (
    <div className="h-72">
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
          <defs>
            <linearGradient id="gscClicksFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="hsl(var(--primary))" stopOpacity={0.32} />
              <stop offset="100%" stopColor="hsl(var(--primary))" stopOpacity={0} />
            </linearGradient>
            {/* Sky-400 through the palette variable, so a panel theme can repaint it. */}
            <linearGradient id="gscImpressionsFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" style={{ stopColor: 'rgb(var(--palette-sky-400))', stopOpacity: 0.22 }} />
              <stop offset="100%" style={{ stopColor: 'rgb(var(--palette-sky-400))', stopOpacity: 0 }} />
            </linearGradient>
          </defs>
          <CartesianGrid strokeDasharray="3 3" vertical={false} className="stroke-border/40" />
          <XAxis dataKey="date" tick={{ fontSize: 11, fill: 'hsl(var(--muted-foreground))' }} tickLine={false} axisLine={false} tickFormatter={(d: string) => f.day(d)} />
          <YAxis yAxisId="clicks" tick={{ fontSize: 11, fill: 'hsl(var(--muted-foreground))' }} tickLine={false} axisLine={false} width={40} />
          <YAxis yAxisId="impressions" orientation="right" tick={{ fontSize: 11, fill: 'hsl(var(--muted-foreground))' }} tickLine={false} axisLine={false} width={50} />
          <ReTooltip content={<GscChartTooltip />} />
          <Area yAxisId="impressions" type="monotone" dataKey="impressions" stroke="rgb(var(--palette-sky-400))" strokeWidth={2} fill="url(#gscImpressionsFill)" />
          <Area yAxisId="clicks" type="monotone" dataKey="clicks" stroke="hsl(var(--primary))" strokeWidth={2.5} fill="url(#gscClicksFill)" />
        </AreaChart>
      </ResponsiveContainer>
      <div className="mt-2 flex items-center justify-center gap-4 text-xs text-muted-foreground">
        <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-primary" />{t('seo.gsc.stat.clicks')}</span>
        <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-sky-400" />{t('seo.gsc.stat.impressions')}</span>
      </div>
    </div>
  );
}

/**
 * Art's clicks-and-impressions chart: the two measures differ by two orders
 * of magnitude, so instead of two value axes on one plot (which invites
 * reading the crossing of the lines) each gets its own plot, one over the
 * other on the same days; the cursor moves through both and one card lists
 * both values.
 */
function GscArtTrend({ rows, kit }: { rows: SeoGscSearchAnalyticsRow[]; kit: ArtChartKit }) {
  const { t } = useTranslation();
  const data = [...rows]
    .sort((a, b) => (a.keys[0] < b.keys[0] ? -1 : 1))
    .map((r) => ({ date: r.keys[0], clicks: r.clicks, impressions: r.impressions }));
  const clicksLabel = t('seo.gsc.stat.clicks');
  const impressionsLabel = t('seo.gsc.stat.impressions');
  const both = [
    { key: 'clicks', label: clicksLabel, n: 1 },
    { key: 'impressions', label: impressionsLabel, n: 2 },
  ];
  const total = (key: 'clicks' | 'impressions') => data.reduce((sum, r) => sum + (r[key] || 0), 0);
  // One width for both value axes, so the two plots share their days.
  const yWidth = Math.max(kit.axisWidth(data.map((r) => r.clicks)), kit.axisWidth(data.map((r) => r.impressions)));
  return (
    <div data-art-chart-multiples="">
      <div>
        <div data-art-chart-multiple-head="">
          <i data-art-chart-key="line" style={{ backgroundColor: kit.color(1) }} aria-hidden />
          <span>{clicksLabel}</span>
          <b>{kit.compact(total('clicks'))}</b>
        </div>
        <div className="h-36" dir="ltr">
          <ArtTrend kit={kit} data={data} xKey="date" series={[both[0]]} tooltipSeries={both} syncId={`gsc-${kit.uid}`} yWidth={yWidth} hideXAxis />
        </div>
      </div>
      <div>
        <div data-art-chart-multiple-head="">
          <i data-art-chart-key="line" style={{ backgroundColor: kit.color(2) }} aria-hidden />
          <span>{impressionsLabel}</span>
          <b>{kit.compact(total('impressions'))}</b>
        </div>
        <div className="h-44" dir="ltr">
          <ArtTrend kit={kit} data={data} xKey="date" series={[both[1]]} syncId={`gsc-${kit.uid}`} yWidth={yWidth} tooltip={false} empty={t('seo.gsc.empty.noData')} />
        </div>
      </div>
    </div>
  );
}

function GscOverview({ workspaceId, propertyId }: { workspaceId: string; propertyId: string }) {
  const { t } = useTranslation();
  const wsPath = useWorkspacePath();
  const range = useMemo(() => last28DaysRange(), []);
  const trend = useGscSearchAnalytics(workspaceId, propertyId, { ...range, dimensions: ['date'] });
  const topQueries = useGscSearchAnalytics(workspaceId, propertyId, { ...range, dimensions: ['query'], rowLimit: 5 });
  const topPages = useGscSearchAnalytics(workspaceId, propertyId, { ...range, dimensions: ['page'], rowLimit: 5 });

  if (!trend.data) {
    const readAgain = () => Promise.all([trend, topQueries, topPages].filter((q) => q.isError).map((q) => q.refetch()));
    return <GscPending query={{ ...trend, refetch: readAgain }} skeleton={<SkeletonStats count={4} />} />;
  }

  const rows = trend.data.rows;
  const stats = summarize(rows);

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <GradientStatCard icon={MousePointerClick} iconGradient="from-indigo-500 to-violet-500" blobColor="bg-indigo-500/15" value={formatCompact(stats.totalClicks)} label={t('seo.gsc.stat.clicks')} />
        <GradientStatCard icon={Eye} iconGradient="from-sky-500 to-cyan-500" blobColor="bg-sky-500/15" value={formatCompact(stats.totalImpressions)} label={t('seo.gsc.stat.impressions')} />
        <GradientStatCard icon={Percent} iconGradient="from-emerald-500 to-teal-500" blobColor="bg-emerald-500/15" value={formatCtr(stats.avgCtr)} label={t('seo.gsc.stat.avgCtr')} />
        <GradientStatCard icon={TrendingUp} iconGradient="from-amber-500 to-orange-500" blobColor="bg-amber-500/15" value={formatPosition(stats.avgPosition)} label={t('seo.gsc.stat.avgPosition')} />
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t('seo.gsc.overview.trendTitle')}</CardTitle>
          <CardDescription>{t('seo.gsc.overview.last28days')}</CardDescription>
        </CardHeader>
        <CardContent>
          <GscTrendChart rows={rows} />
        </CardContent>
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <MiniRankedList
          title={t('seo.gsc.overview.topQueries')}
          query={topQueries}
          viewAllHref={wsPath('/seo/gsc-insights/queries')}
        />
        <MiniRankedList
          title={t('seo.gsc.overview.topPages')}
          query={topPages}
          viewAllHref={wsPath('/seo/gsc-insights/pages')}
        />
      </div>
    </div>
  );
}

/** A page's address among the rows; what people searched for is text. */
const isAddress = (key: string) => /^https?:\/\//i.test(key);

function MiniRankedList({
  title, query, viewAllHref,
}: { title: string; query: ReturnType<typeof useGscSearchAnalytics>; viewAllHref: string }) {
  const { t } = useTranslation();
  const rows = query.data?.rows || [];
  // Art ranks the rows as bars of their clicks (src/themes/art/charts); null in Classic.
  const art = useArtCharts();
  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
        <CardTitle className="text-base">{title}</CardTitle>
        <Button asChild variant="ghost" size="sm" className="h-7 gap-1 text-xs text-muted-foreground">
          <Link to={viewAllHref}>{t('seo.gsc.overview.viewAll')}<ArrowUpRight className="h-3 w-3" /></Link>
        </Button>
      </CardHeader>
      <CardContent>
        {!query.data ? (
          <GscPending query={query} skeleton={<SkeletonTable rows={5} columns={2} withHeader={false} />} />
        ) : rows.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">{t('seo.gsc.empty.noData')}</p>
        ) : art ? (
          <ArtBarList
            className="pt-1"
            locale={art.locale}
            n={1}
            items={rows.map((r) => ({
              key: r.keys[0],
              label: <span data-latin-digits="">{prettyUrl(r.keys[0])}</span>,
              title: prettyUrl(r.keys[0]),
              labelDir: isAddress(r.keys[0]) ? 'ltr' as const : 'auto' as const,
              value: r.clicks,
              display: art.compact(r.clicks),
            }))}
          />
        ) : (
          <div className="space-y-1.5">
            {rows.map((r) => (
              <div key={r.keys[0]} className="flex items-center justify-between gap-3 py-1 text-sm">
                <span data-latin-digits="" {...(isAddress(r.keys[0]) ? ADDRESS : undefined)} className="truncate text-foreground">{prettyUrl(r.keys[0])}</span>
                <span className="shrink-0 tabular-nums text-muted-foreground">{formatCompact(r.clicks)}</span>
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function GscPerformance({ workspaceId, propertyId }: { workspaceId: string; propertyId: string }) {
  const { t } = useTranslation();
  const f = useReportFormat();
  const range = useMemo(() => last28DaysRange(), []);
  const trend = useGscSearchAnalytics(workspaceId, propertyId, { ...range, dimensions: ['date'] });

  if (!trend.data) return <GscPending query={trend} skeleton={<SkeletonStats count={4} />} />;

  const rows = [...(trend.data.rows)].sort((a, b) => (a.keys[0] < b.keys[0] ? 1 : -1));
  const stats = summarize(rows);

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <GradientStatCard icon={MousePointerClick} iconGradient="from-indigo-500 to-violet-500" blobColor="bg-indigo-500/15" value={formatCompact(stats.totalClicks)} label={t('seo.gsc.stat.clicks')} />
        <GradientStatCard icon={Eye} iconGradient="from-sky-500 to-cyan-500" blobColor="bg-sky-500/15" value={formatCompact(stats.totalImpressions)} label={t('seo.gsc.stat.impressions')} />
        <GradientStatCard icon={Percent} iconGradient="from-emerald-500 to-teal-500" blobColor="bg-emerald-500/15" value={formatCtr(stats.avgCtr)} label={t('seo.gsc.stat.avgCtr')} />
        <GradientStatCard icon={TrendingUp} iconGradient="from-amber-500 to-orange-500" blobColor="bg-amber-500/15" value={formatPosition(stats.avgPosition)} label={t('seo.gsc.stat.avgPosition')} />
      </div>
      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t('seo.gsc.overview.trendTitle')}</CardTitle>
          <CardDescription>{t('seo.gsc.overview.last28days')}</CardDescription>
        </CardHeader>
        <CardContent><GscTrendChart rows={rows} /></CardContent>
      </Card>
      <Card>
        <CardHeader><CardTitle className="text-base">{t('seo.gsc.performance.byDay')}</CardTitle></CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('seo.gsc.column.date')}</TableHead>
                <TableHead className="text-end">{t('seo.gsc.stat.clicks')}</TableHead>
                <TableHead className="text-end">{t('seo.gsc.stat.impressions')}</TableHead>
                <TableHead className="text-end">{t('seo.gsc.stat.avgCtr')}</TableHead>
                <TableHead className="text-end">{t('seo.gsc.stat.avgPosition')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((r) => (
                <TableRow key={r.keys[0]}>
                  <TableCell className="font-medium">{f.day(r.keys[0])}</TableCell>
                  <TableCell className="text-end tabular-nums">{formatCompact(r.clicks)}</TableCell>
                  <TableCell className="text-end tabular-nums">{formatCompact(r.impressions)}</TableCell>
                  <TableCell className="text-end tabular-nums">{formatCtr(r.ctr)}</TableCell>
                  <TableCell className="text-end tabular-nums">{formatPosition(r.position)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}

function GscDimensionPage({
  workspaceId, propertyId, dimension, keyLabelKey,
}: { workspaceId: string; propertyId: string; dimension: SeoGscDimension; keyLabelKey: string }) {
  const { t } = useTranslation();
  const range = useMemo(() => last28DaysRange(), []);
  const query = useGscSearchAnalytics(workspaceId, propertyId, { ...range, dimensions: [dimension], rowLimit: 100 });

  if (!query.data) return <GscPending query={query} skeleton={<SkeletonTable rows={8} columns={5} />} />;

  const rows = query.data.rows;
  const stats = summarize(rows);

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <GradientStatCard icon={MousePointerClick} iconGradient="from-indigo-500 to-violet-500" blobColor="bg-indigo-500/15" value={formatCompact(stats.totalClicks)} label={t('seo.gsc.stat.clicks')} />
        <GradientStatCard icon={Eye} iconGradient="from-sky-500 to-cyan-500" blobColor="bg-sky-500/15" value={formatCompact(stats.totalImpressions)} label={t('seo.gsc.stat.impressions')} />
        <GradientStatCard icon={Percent} iconGradient="from-emerald-500 to-teal-500" blobColor="bg-emerald-500/15" value={formatCtr(stats.avgCtr)} label={t('seo.gsc.stat.avgCtr')} />
        <GradientStatCard icon={TrendingUp} iconGradient="from-amber-500 to-orange-500" blobColor="bg-amber-500/15" value={formatPosition(stats.avgPosition)} label={t('seo.gsc.stat.avgPosition')} />
      </div>
      <Card>
        <CardContent className="pt-6">
          {rows.length === 0 ? (
            <p className="py-10 text-center text-sm text-muted-foreground">{t('seo.gsc.empty.noData')}</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t(keyLabelKey as TranslationKey)}</TableHead>
                  <TableHead className="text-end">{t('seo.gsc.stat.clicks')}</TableHead>
                  <TableHead className="text-end">{t('seo.gsc.stat.impressions')}</TableHead>
                  <TableHead className="text-end">{t('seo.gsc.stat.avgCtr')}</TableHead>
                  <TableHead className="text-end">{t('seo.gsc.stat.avgPosition')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((r) => (
                  <TableRow key={r.keys[0]}>
                    <TableCell data-latin-digits="" {...(dimension === 'page' ? ADDRESS : undefined)} className={`max-w-[420px] truncate font-medium ${dimension === 'page' ? 'rtl:text-end' : ''}`} title={prettyUrl(r.keys[0])}>{prettyUrl(r.keys[0])}</TableCell>
                    <TableCell className="text-end tabular-nums">{formatCompact(r.clicks)}</TableCell>
                    <TableCell className="text-end tabular-nums">{formatCompact(r.impressions)}</TableCell>
                    <TableCell className="text-end tabular-nums">{formatCtr(r.ctr)}</TableCell>
                    <TableCell className="text-end tabular-nums">{formatPosition(r.position)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

const DEVICE_ICON: Record<string, typeof Monitor> = { DESKTOP: Monitor, MOBILE: Smartphone, TABLET: Tablet };

function GscDevices({ workspaceId, propertyId }: { workspaceId: string; propertyId: string }) {
  const { t } = useTranslation();
  const f = useReportFormat();
  const range = useMemo(() => last28DaysRange(), []);
  const query = useGscSearchAnalytics(workspaceId, propertyId, { ...range, dimensions: ['device'] });

  if (!query.data) return <GscPending query={query} skeleton={<SkeletonStats count={3} />} />;

  const rows = [...(query.data.rows)].sort((a, b) => b.clicks - a.clicks);
  const totalClicks = rows.reduce((s, r) => s + r.clicks, 0);

  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
      {rows.map((r) => {
        const Icon = DEVICE_ICON[r.keys[0]] || Globe2;
        const share = totalClicks > 0 ? (r.clicks / totalClicks) * 100 : 0;
        return (
          <Card key={r.keys[0]}>
            <CardContent className="flex flex-col gap-3 p-5">
              <div className="flex items-center gap-2">
                <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-500 to-violet-500 text-white shadow-md">
                  <Icon className="h-4 w-4" />
                </span>
                <span className="text-sm font-semibold capitalize">{f.rowLabel('device', { key: r.keys[0], label: r.keys[0].toLowerCase() })}</span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                <div className="h-full rounded-full bg-primary" style={{ width: `${share}%` }} />
              </div>
              <div className="grid grid-cols-2 gap-2 text-sm">
                <div>
                  <p className="text-xs text-muted-foreground">{t('seo.gsc.stat.clicks')}</p>
                  <p className="font-semibold tabular-nums">{formatCompact(r.clicks)}</p>
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">{t('seo.gsc.stat.impressions')}</p>
                  <p className="font-semibold tabular-nums">{formatCompact(r.impressions)}</p>
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">{t('seo.gsc.stat.avgCtr')}</p>
                  <p className="font-semibold tabular-nums">{formatCtr(r.ctr)}</p>
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">{t('seo.gsc.stat.avgPosition')}</p>
                  <p className="font-semibold tabular-nums">{formatPosition(r.position)}</p>
                </div>
              </div>
            </CardContent>
          </Card>
        );
      })}
      {rows.length === 0 && (
        <p className="col-span-full py-10 text-center text-sm text-muted-foreground">{t('seo.gsc.empty.noData')}</p>
      )}
    </div>
  );
}

/**
 * "Striking distance" queries — real Search Console signal, never
 * fabricated: ranking positions 4-20 with meaningful impression volume are
 * the ones most likely to move up a page of results with focused effort.
 */
function GscOpportunities({ workspaceId, propertyId }: { workspaceId: string; propertyId: string }) {
  const { t } = useTranslation();
  const range = useMemo(() => last28DaysRange(), []);
  const query = useGscSearchAnalytics(workspaceId, propertyId, { ...range, dimensions: ['query'], rowLimit: 1000 });

  if (!query.data) return <GscPending query={query} skeleton={<SkeletonTable rows={8} columns={5} />} />;

  const opportunities = (query.data.rows)
    .filter((r) => r.position >= 4 && r.position <= 20 && r.impressions >= 10)
    .sort((a, b) => b.impressions - a.impressions)
    .slice(0, 50);

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center gap-2">
          <Sparkles className="h-4 w-4 text-amber-500" />
          <CardTitle className="text-base">{t('seo.gsc.opportunities.title')}</CardTitle>
        </div>
        <CardDescription>{t('seo.gsc.opportunities.description')}</CardDescription>
      </CardHeader>
      <CardContent>
        {opportunities.length === 0 ? (
          <p className="py-10 text-center text-sm text-muted-foreground">{t('seo.gsc.opportunities.empty')}</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('seo.gsc.column.query')}</TableHead>
                <TableHead className="text-end">{t('seo.gsc.stat.impressions')}</TableHead>
                <TableHead className="text-end">{t('seo.gsc.stat.clicks')}</TableHead>
                <TableHead className="text-end">{t('seo.gsc.stat.avgCtr')}</TableHead>
                <TableHead className="text-end">{t('seo.gsc.stat.avgPosition')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {opportunities.map((r) => (
                <TableRow key={r.keys[0]}>
                  <TableCell className="max-w-[420px] truncate font-medium" title={r.keys[0]}>{r.keys[0]}</TableCell>
                  <TableCell className="text-end tabular-nums">{formatCompact(r.impressions)}</TableCell>
                  <TableCell className="text-end tabular-nums">{formatCompact(r.clicks)}</TableCell>
                  <TableCell className="text-end tabular-nums">{formatCtr(r.ctr)}</TableCell>
                  <TableCell className="text-end tabular-nums">
                    <Badge variant="outline" className="tabular-nums">{formatPosition(r.position)}</Badge>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}
