/**
 * SEO — Web Analytics. Unlike the other SEO tools, this reads data that was
 * ALREADY being collected: the chat widget's tracking snippet
 * (public/widget/loader.js) writes a session + page view on every page load
 * regardless of whether the visitor opens chat (server/routes/widget.ts's
 * POST /track). This section is purely a new reporting layer over that data
 * — see database/migrations/145_web_analytics.sql's header comment. Custom
 * events (window.gsAnalytics.track(...)) are the one genuinely new signal.
 *
 * All 21 leaves across the six report groups (Overview, Traffic Sources,
 * Pages, Geography, Browsers & systems, Events) render here, sharing one
 * workspace-wide date-range control and two generic table components
 * (BreakdownTable for every "group by X, count sessions" report,
 * PagesTable for every URL-keyed report).
 */
import { useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Users, Eye, Layers, TrendingUp, Globe2, Link2, Megaphone, FileText, LogIn, LogOut,
  Copy, AlertTriangle, Network, Sparkles, Flag, Building2, Languages, Chrome, Monitor,
  Smartphone, Zap, Filter, Plus, Trash2, ChevronRight, ChevronDown, Clock, MousePointerClick,
} from 'lucide-react';
import { useTranslation, type TranslationKey } from '@/i18n';
import { useWorkspacePath } from '@/hooks/useWorkspace';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger, DialogFooter,
} from '@/components/ui/dialog';
import {
  AlertDialog, AlertDialogTrigger, AlertDialogContent, AlertDialogHeader, AlertDialogTitle,
  AlertDialogDescription, AlertDialogFooter, AlertDialogCancel, AlertDialogAction,
} from '@/components/ui/alert-dialog';
import { SkeletonStats, SkeletonTable } from '@/components/common/Skeletons';
import { ReadPending } from '@/components/common/ReadPending';
import { PlanLockedOverlay } from '@/components/plan/PlanLockedOverlay';
import { toast } from '@/lib/toast';
import { UNLIMITED, limitReached } from '../../../../shared/planLimits';
import {
  useWebAnalyticsOverview, useWebAnalyticsLiveVisitors, useWebAnalyticsTrafficSources, useWebAnalyticsGeography,
  useWebAnalyticsBrowsersSystems, useWebAnalyticsPages, useWebAnalyticsClonedPages,
  useWebAnalyticsSiteStructure, useWebAnalyticsPossible404s, useWebAnalyticsTrackedEvents,
  useWebAnalyticsEventPropertyKeys, useWebAnalyticsEventPropertyBreakdown,
  useFunnels, useCreateFunnel, useDeleteFunnel, useFunnelResults, useWebAnalyticsLimits,
} from '@/hooks/useWebAnalytics';
import { useAnalyticsRange, type RangePreset } from '@/hooks/useAnalyticsRange';
import {
  WebAnalyticsApiError, type BreakdownRow, type SiteStructureNode, type FunnelStep, type TrackedEventRow,
  type TrafficSourceDimension, type GeographyDimension, type BrowsersSystemsDimension,
} from '@/lib/webAnalytics-api';
import { GradientStatCard } from './SeoPage';
import { useReportFormat } from './reportFormat';
import { ADDRESS } from './address';
import { useArtCharts } from '@/themes/art/charts/useArtCharts';
import { ArtTrend } from '@/themes/art/charts/ArtTrend';
import { ArtChartLegend } from '@/themes/art/charts/ArtChartLegend';
import {
  ResponsiveContainer, AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip as ReTooltip,
} from 'recharts';

// ─── Formatting ─────────────────────────────────────────────────────────

/** Decode percent-encoded URLs/paths so non-Latin slugs read like the browser address bar. */
function prettyUrl(value: string): string {
  if (!value) return value;
  try {
    return decodeURI(value);
  } catch {
    try {
      return decodeURIComponent(value);
    } catch {
      return value;
    }
  }
}

function webAnalyticsErrorMessage(err: unknown, t: (k: TranslationKey) => string): string {
  if (err instanceof WebAnalyticsApiError) {
    const key = `seo.webAnalytics.errors.${err.code}`;
    const translated = t(key as TranslationKey);
    if (translated !== key) return translated;
    if (err.upgradeRequired) return t('seo.webAnalytics.errors.limit_reached');
  }
  return t('seo.webAnalytics.errors.generic');
}

// ─── Entry point ──────────────────────────────────────────────────────────

export function WebAnalyticsSection({ workspaceId, subsectionKey }: { workspaceId: string; subsectionKey: string }) {
  return (
    <PlanLockedOverlay moduleKey="web_analytics">
      <WebAnalyticsInner workspaceId={workspaceId} subsectionKey={subsectionKey} />
    </PlanLockedOverlay>
  );
}

/** A report's query, as its table reads it. */
type ReportQuery<T> = { data?: T; isError: boolean; refetch: () => unknown };

/** Until a report has its answer: a skeleton, or a retry when it could not be read. */
function ReportPending({ query, skeleton }: { query: ReportQuery<unknown>; skeleton: React.ReactNode }) {
  const { t } = useTranslation();
  return <ReadPending query={query} skeleton={skeleton} title={t('seo.webAnalytics.errors.generic')} />;
}

/** The report's figures are not of the whole range. */
function TruncatedNotice({ text }: { text?: string }) {
  const { t } = useTranslation();
  return (
    <Badge variant="outline" data-report-truncated="" className="mt-1 w-fit gap-1 text-[10px] text-amber-600">
      <AlertTriangle className="h-3 w-3 shrink-0" />{text ?? t('seo.webAnalytics.truncatedLatest')}
    </Badge>
  );
}

function LiveVisitorsBadge({ workspaceId }: { workspaceId: string }) {
  const { t } = useTranslation();
  const f = useReportFormat();
  const { data } = useWebAnalyticsLiveVisitors(workspaceId);
  if (!data) return null;
  const count = data.count;
  return (
    <span data-live-visitors className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
      <span className="relative flex h-2 w-2">
        {count > 0 && <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />}
        <span className={`relative inline-flex h-2 w-2 rounded-full ${count > 0 ? 'bg-emerald-500' : 'bg-muted-foreground/40'}`} />
      </span>
      {t('seo.webAnalytics.liveVisitors', { count: f.number(count) })}
    </span>
  );
}

function WebAnalyticsInner({ workspaceId, subsectionKey }: { workspaceId: string; subsectionKey: string }) {
  const { t } = useTranslation();
  const [preset, setPreset] = useState<RangePreset>('28d');
  const range = useAnalyticsRange(preset);

  return (
    <div className="flex flex-col gap-4">
      <div data-page-toolbar className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
          <p className="text-xs text-muted-foreground">{t('seo.webAnalytics.dataSourceNote')}</p>
          <LiveVisitorsBadge workspaceId={workspaceId} />
        </div>
        <Select value={preset} onValueChange={(v) => setPreset(v as RangePreset)}>
          <SelectTrigger className="h-8 w-[160px] shrink-0 text-xs"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="7d">{t('seo.webAnalytics.range.last7')}</SelectItem>
            <SelectItem value="28d">{t('seo.webAnalytics.range.last28')}</SelectItem>
            <SelectItem value="90d">{t('seo.webAnalytics.range.last90')}</SelectItem>
          </SelectContent>
        </Select>
      </div>

      <WebAnalyticsDataView workspaceId={workspaceId} subsectionKey={subsectionKey} range={range} />
    </div>
  );
}

function WebAnalyticsDataView({ workspaceId, subsectionKey, range }: { workspaceId: string; subsectionKey: string; range: { startDate: string; endDate: string } }) {
  switch (subsectionKey) {
    case 'overview': return <OverviewView workspaceId={workspaceId} range={range} />;
    case 'channels': return <TrafficSourceView workspaceId={workspaceId} range={range} dimension="channel" />;
    case 'sources': return <TrafficSourceView workspaceId={workspaceId} range={range} dimension="source" />;
    case 'campaigns': return <TrafficSourceView workspaceId={workspaceId} range={range} dimension="campaign" />;
    case 'topPages': return <PagesView workspaceId={workspaceId} range={range} kind="top" />;
    case 'entryPages': return <PagesView workspaceId={workspaceId} range={range} kind="entry" />;
    case 'exitPages': return <PagesView workspaceId={workspaceId} range={range} kind="exit" />;
    case 'new': return <PagesView workspaceId={workspaceId} range={range} kind="new" />;
    case 'clonedPages': return <ClonedPagesView workspaceId={workspaceId} range={range} />;
    case 'possible404': return <Possible404View workspaceId={workspaceId} range={range} />;
    case 'siteStructure': return <SiteStructureView workspaceId={workspaceId} range={range} />;
    case 'continents': return <GeographyView workspaceId={workspaceId} range={range} dimension="continent" />;
    case 'countries': return <GeographyView workspaceId={workspaceId} range={range} dimension="country" />;
    case 'cities': return <GeographyView workspaceId={workspaceId} range={range} dimension="city" />;
    case 'languages': return <GeographyView workspaceId={workspaceId} range={range} dimension="language" />;
    case 'browsers': return <BrowsersSystemsView workspaceId={workspaceId} range={range} dimension="browser" />;
    case 'operatingSystems': return <BrowsersSystemsView workspaceId={workspaceId} range={range} dimension="os" />;
    case 'devices': return <BrowsersSystemsView workspaceId={workspaceId} range={range} dimension="device" />;
    case 'trackedEvents': return <TrackedEventsView workspaceId={workspaceId} range={range} />;
    case 'funnels': return <FunnelsView workspaceId={workspaceId} range={range} />;
    case 'eventProperties': return <EventPropertiesView workspaceId={workspaceId} range={range} />;
    default: return null;
  }
}

// ─── Shared: breakdown table (key/label + sessions + pageviews, bar chart) ─

function BreakdownTable({ query, keyLabel, dimension, limit }: { query: ReportQuery<{ rows: BreakdownRow[] }>; keyLabel: string; dimension: string; limit?: number }) {
  const { t } = useTranslation();
  const f = useReportFormat();
  const Icon = DIMENSION_ICON[dimension];
  if (!query.data) return <ReportPending query={query} skeleton={<SkeletonTable rows={8} columns={3} />} />;
  const { rows } = query.data;
  if (rows.length === 0) return <p data-report-empty className="py-10 text-center text-sm text-muted-foreground">{t('seo.webAnalytics.empty.noData')}</p>;
  const visibleRows = limit ? rows.slice(0, limit) : rows;
  const max = Math.max(...rows.map((r) => r.sessions), 1);
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>{keyLabel}</TableHead>
          <TableHead className="text-end">{t('seo.webAnalytics.column.sessions')}</TableHead>
          <TableHead className="text-end">{t('seo.webAnalytics.column.pageviews')}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {visibleRows.map((r) => (
          <TableRow key={r.key}>
            <TableCell className="max-w-[280px]">
              <div className="flex items-center gap-2">
                <Icon className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                <span {...(dimension === 'source' ? ADDRESS : undefined)} className="truncate font-medium" title={f.rowLabel(dimension, r)}>{f.rowLabel(dimension, r)}</span>
              </div>
              <div data-chart-meter="" className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-muted">
                <div data-chart-meter-fill="" data-zero={r.sessions > 0 ? undefined : ''} className="h-full rounded-full bg-primary" style={{ width: `${(r.sessions / max) * 100}%` }} />
              </div>
            </TableCell>
            <TableCell className="text-end tabular-nums">{f.compact(r.sessions)}</TableCell>
            <TableCell className="text-end tabular-nums text-muted-foreground">{f.compact(r.pageviews)}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function ReportCard({ title, description, truncated, truncatedText, children }: { title: string; description?: string; truncated?: boolean; truncatedText?: string; children: React.ReactNode }) {
  return (
    <Card data-report-card>
      <CardHeader>
        <CardTitle data-report-title className="text-base">{title}</CardTitle>
        {description && <CardDescription>{description}</CardDescription>}
        {truncated && <TruncatedNotice text={truncatedText} />}
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  );
}

// ─── Overview ──────────────────────────────────────────────────────────

/** What Recharts hands a custom tooltip (only the fields read here). */
type ChartTooltipProps = {
  active?: boolean;
  label?: string;
  payload?: Array<{ dataKey?: string | number; color?: string; value?: number }>;
};

function OverviewChartTooltip({ active, payload, label }: ChartTooltipProps) {
  const { t } = useTranslation();
  const f = useReportFormat();
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-lg border border-border/60 bg-popover px-3 py-2 shadow-lg">
      <p className="mb-1 text-xs font-medium text-foreground">{f.day(label, 'tooltip')}</p>
      {payload.map((p) => (
        <div key={p.dataKey} className="flex items-center gap-2 text-xs">
          <span className="h-2 w-2 rounded-full" style={{ backgroundColor: p.color }} />
          <span className="text-muted-foreground">{p.dataKey === 'sessions' ? t('seo.webAnalytics.column.sessions') : t('seo.webAnalytics.column.pageviews')}</span>
          <span className="ms-auto font-semibold tabular-nums text-foreground">{f.compact(p.value)}</span>
        </div>
      ))}
    </div>
  );
}

function OverviewView({ workspaceId, range }: { workspaceId: string; range: { startDate: string; endDate: string } }) {
  const { t } = useTranslation();
  const f = useReportFormat();
  const query = useWebAnalyticsOverview(workspaceId, range);
  const { data } = query;
  // Art draws the trend with its chart kit (src/themes/art/charts); null in Classic.
  const art = useArtCharts();

  if (!data) return <ReportPending query={query} skeleton={<SkeletonStats count={4} />} />;

  return (
    <div className="flex flex-col gap-4">
      {data.truncated && <TruncatedNotice />}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        <GradientStatCard icon={Eye} iconGradient="from-sky-500 to-cyan-500" blobColor="bg-sky-500/15" value={f.compact(data.pageviews)} label={t('seo.webAnalytics.stat.pageviews')} />
        <GradientStatCard icon={TrendingUp} iconGradient="from-amber-500 to-orange-500" blobColor="bg-amber-500/15" value={f.compact(data.uniqueVisitors)} label={t('seo.webAnalytics.stat.uniqueVisitors')} />
        <GradientStatCard icon={Users} iconGradient="from-indigo-500 to-violet-500" blobColor="bg-indigo-500/15" value={f.compact(data.sessions)} label={t('seo.webAnalytics.stat.sessions')} />
        <GradientStatCard icon={Layers} iconGradient="from-emerald-500 to-teal-500" blobColor="bg-emerald-500/15" value={f.number(data.avgPagesPerSession)} label={t('seo.webAnalytics.stat.avgPagesPerSession')} />
        <GradientStatCard icon={MousePointerClick} iconGradient="from-rose-500 to-pink-500" blobColor="bg-rose-500/15" value={f.percent(data.bounceRate)} label={t('seo.webAnalytics.stat.bounceRate')} />
        <GradientStatCard icon={Clock} iconGradient="from-slate-500 to-slate-700" blobColor="bg-slate-500/15" value={f.duration(data.avgVisitDurationSeconds)} label={t('seo.webAnalytics.stat.visitDuration')} />
      </div>

      {art ? (
        <Card data-chart-card="trend">
          <CardHeader>
            <div data-art-chart-head="">
              <CardTitle className="text-base">{t('seo.webAnalytics.overview.trendTitle')}</CardTitle>
              <ArtChartLegend
                align="end"
                items={[
                  { key: 'sessions', n: 1, label: t('seo.webAnalytics.column.sessions'), value: art.compact(data.sessions) },
                  { key: 'pageviews', n: 2, label: t('seo.webAnalytics.column.pageviews'), value: art.compact(data.pageviews) },
                ]}
              />
            </div>
          </CardHeader>
          <CardContent>
            <div className="h-72" dir="ltr">
              <ArtTrend
                kit={art}
                data={data.trend}
                xKey="date"
                series={[
                  { key: 'sessions', n: 1, label: t('seo.webAnalytics.column.sessions') },
                  { key: 'pageviews', n: 2, kind: 'line', label: t('seo.webAnalytics.column.pageviews') },
                ]}
                empty={t('seo.webAnalytics.empty.noData')}
              />
            </div>
          </CardContent>
        </Card>
      ) : (
      <Card data-chart-card="trend">
        <CardHeader>
          <CardTitle className="text-base">{t('seo.webAnalytics.overview.trendTitle')}</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={data.trend} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
                <defs>
                  <linearGradient id="waSessionsFill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="hsl(var(--primary))" stopOpacity={0.32} />
                    <stop offset="100%" stopColor="hsl(var(--primary))" stopOpacity={0} />
                  </linearGradient>
                  {/* Sky-400 through the palette variable, so a panel theme can repaint it. */}
                  <linearGradient id="waPageviewsFill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" style={{ stopColor: 'rgb(var(--palette-sky-400))', stopOpacity: 0.22 }} />
                    <stop offset="100%" style={{ stopColor: 'rgb(var(--palette-sky-400))', stopOpacity: 0 }} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" vertical={false} className="stroke-border/40" />
                <XAxis dataKey="date" tick={{ fontSize: 11, fill: 'hsl(var(--muted-foreground))' }} tickLine={false} axisLine={false} tickFormatter={(d: string) => f.day(d)} />
                <YAxis tick={{ fontSize: 11, fill: 'hsl(var(--muted-foreground))' }} tickLine={false} axisLine={false} width={40} />
                <ReTooltip content={<OverviewChartTooltip />} />
                <Area type="monotone" dataKey="pageviews" stroke="rgb(var(--palette-sky-400))" strokeWidth={2} fill="url(#waPageviewsFill)" />
                <Area type="monotone" dataKey="sessions" stroke="hsl(var(--primary))" strokeWidth={2.5} fill="url(#waSessionsFill)" />
              </AreaChart>
            </ResponsiveContainer>
          </div>
          <div className="mt-2 flex items-center justify-center gap-4 text-xs text-muted-foreground">
            <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-primary" />{t('seo.webAnalytics.column.sessions')}</span>
            <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-sky-400" />{t('seo.webAnalytics.column.pageviews')}</span>
          </div>
        </CardContent>
      </Card>
      )}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <OverviewTrafficSourcesCard workspaceId={workspaceId} range={range} />
        <OverviewPagesCard workspaceId={workspaceId} range={range} />
        <OverviewGeographyCard workspaceId={workspaceId} range={range} />
        <OverviewBrowsersSystemsCard workspaceId={workspaceId} range={range} />
      </div>
      <OverviewTrackedEventsCard workspaceId={workspaceId} range={range} />
    </div>
  );
}

/** Shared shell for an Overview mini-card: title + optional dimension tabs + a capped table + "View more" link to the full report. */
function OverviewMiniCard({
  title, truncated, tabs, activeTab, onTabChange, viewMoreHref, children,
}: {
  title: string;
  truncated?: boolean;
  tabs?: Array<{ value: string; label: string }>;
  activeTab?: string;
  onTabChange?: (value: string) => void;
  viewMoreHref: string;
  children: React.ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <Card data-report-card="mini">
      <CardHeader className="pb-3">
        <CardTitle className="text-base">{title}</CardTitle>
        {truncated && <TruncatedNotice />}
        {tabs && tabs.length > 1 && (
          <Tabs value={activeTab} onValueChange={onTabChange}>
            <TabsList className="h-8 bg-muted/60">
              {tabs.map((tb) => (
                <TabsTrigger key={tb.value} value={tb.value} className="px-2.5 py-1 text-xs">{tb.label}</TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
        )}
      </CardHeader>
      <CardContent className="pt-0">
        {children}
        <div data-report-more className="mt-3 text-end">
          <Link to={viewMoreHref} className="text-xs font-medium text-primary hover:underline">{t('seo.webAnalytics.viewMore')}</Link>
        </div>
      </CardContent>
    </Card>
  );
}

const OVERVIEW_MINI_ROW_LIMIT = 5;

function OverviewTrafficSourcesCard({ workspaceId, range }: { workspaceId: string; range: { startDate: string; endDate: string } }) {
  const { t } = useTranslation();
  const wsPath = useWorkspacePath();
  const [dimension, setDimension] = useState<TrafficSourceDimension>('channel');
  const query = useWebAnalyticsTrafficSources(workspaceId, dimension, range);
  const leafKey = dimension === 'channel' ? 'channels' : dimension === 'source' ? 'sources' : 'campaigns';
  return (
    <OverviewMiniCard
      truncated={query.data?.truncated}
      title={t('seo.nav.item.trafficSources')}
      tabs={[
        { value: 'channel', label: t('seo.nav.item.channels') },
        { value: 'source', label: t('seo.nav.item.sources') },
        { value: 'campaign', label: t('seo.nav.item.campaigns') },
      ]}
      activeTab={dimension}
      onTabChange={(v) => setDimension(v as TrafficSourceDimension)}
      viewMoreHref={wsPath(`/analytics/${leafKey}`)}
    >
      <BreakdownTable query={query} keyLabel={t(TRAFFIC_SOURCE_COLUMN_KEY[dimension] as TranslationKey)} dimension={dimension} limit={OVERVIEW_MINI_ROW_LIMIT} />
    </OverviewMiniCard>
  );
}

function OverviewPagesCard({ workspaceId, range }: { workspaceId: string; range: { startDate: string; endDate: string } }) {
  const { t } = useTranslation();
  const wsPath = useWorkspacePath();
  const [kind, setKind] = useState<'top' | 'entry' | 'exit'>('top');
  const query = useWebAnalyticsPages(workspaceId, kind, range);
  const leafKey = kind === 'top' ? 'topPages' : kind === 'entry' ? 'entryPages' : 'exitPages';
  return (
    <OverviewMiniCard
      truncated={query.data?.truncated}
      title={t('seo.nav.item.pages')}
      tabs={[
        { value: 'top', label: t('seo.nav.item.topPages') },
        { value: 'entry', label: t('seo.nav.item.entryPages') },
        { value: 'exit', label: t('seo.nav.item.exitPages') },
      ]}
      activeTab={kind}
      onTabChange={(v) => setKind(v as 'top' | 'entry' | 'exit')}
      viewMoreHref={wsPath(`/analytics/${leafKey}`)}
    >
      <PagesTable query={query} icon={pagesIcon(kind)} limit={OVERVIEW_MINI_ROW_LIMIT} />
    </OverviewMiniCard>
  );
}

function OverviewGeographyCard({ workspaceId, range }: { workspaceId: string; range: { startDate: string; endDate: string } }) {
  const { t } = useTranslation();
  const wsPath = useWorkspacePath();
  const [dimension, setDimension] = useState<'country' | 'language'>('country');
  const query = useWebAnalyticsGeography(workspaceId, dimension, range);
  const labelKey = `seo.webAnalytics.column.${dimension}`;
  return (
    <OverviewMiniCard
      truncated={query.data?.truncated}
      title={t('seo.nav.item.geography')}
      tabs={[
        { value: 'country', label: t('seo.nav.item.countries') },
        { value: 'language', label: t('seo.nav.item.languages') },
      ]}
      activeTab={dimension}
      onTabChange={(v) => setDimension(v as 'country' | 'language')}
      viewMoreHref={wsPath(`/analytics/${dimension === 'country' ? 'countries' : 'languages'}`)}
    >
      <BreakdownTable query={query} keyLabel={t(labelKey as TranslationKey)} dimension={dimension} limit={OVERVIEW_MINI_ROW_LIMIT} />
    </OverviewMiniCard>
  );
}

function OverviewBrowsersSystemsCard({ workspaceId, range }: { workspaceId: string; range: { startDate: string; endDate: string } }) {
  const { t } = useTranslation();
  const wsPath = useWorkspacePath();
  const [dimension, setDimension] = useState<BrowsersSystemsDimension>('browser');
  const query = useWebAnalyticsBrowsersSystems(workspaceId, dimension, range);
  const labelKey = dimension === 'browser' ? 'seo.webAnalytics.column.browser' : dimension === 'os' ? 'seo.webAnalytics.column.os' : 'seo.webAnalytics.column.device';
  const leafKey = dimension === 'browser' ? 'browsers' : dimension === 'os' ? 'operatingSystems' : 'devices';
  return (
    <OverviewMiniCard
      truncated={query.data?.truncated}
      title={t('seo.nav.item.browsersSystems')}
      tabs={[
        { value: 'browser', label: t('seo.nav.item.browsers') },
        { value: 'os', label: t('seo.nav.item.operatingSystems') },
        { value: 'device', label: t('seo.nav.item.devices') },
      ]}
      activeTab={dimension}
      onTabChange={(v) => setDimension(v as BrowsersSystemsDimension)}
      viewMoreHref={wsPath(`/analytics/${leafKey}`)}
    >
      <BreakdownTable query={query} keyLabel={t(labelKey as TranslationKey)} dimension={dimension} limit={OVERVIEW_MINI_ROW_LIMIT} />
    </OverviewMiniCard>
  );
}

function OverviewTrackedEventsCard({ workspaceId, range }: { workspaceId: string; range: { startDate: string; endDate: string } }) {
  const { t } = useTranslation();
  const wsPath = useWorkspacePath();
  const query = useWebAnalyticsTrackedEvents(workspaceId, range);
  return (
    <OverviewMiniCard title={t('seo.nav.item.trackedEvents')} truncated={query.data?.truncated} viewMoreHref={wsPath('/analytics/trackedEvents')}>
      <TrackedEventsTable query={query} limit={OVERVIEW_MINI_ROW_LIMIT} />
    </OverviewMiniCard>
  );
}

// ─── Traffic sources / Geography / Browsers & systems ───────────────────

const DIMENSION_ICON: Record<string, React.ComponentType<{ className?: string }>> = {
  channel: Filter, source: Link2, campaign: Megaphone,
  continent: Globe2, country: Flag, city: Building2, language: Languages,
  browser: Chrome, os: Monitor, device: Smartphone,
};

const TRAFFIC_SOURCE_TITLE_KEY: Record<TrafficSourceDimension, string> = {
  channel: 'seo.nav.item.channels',
  source: 'seo.nav.item.sources',
  campaign: 'seo.nav.item.campaigns',
};
const TRAFFIC_SOURCE_COLUMN_KEY: Record<TrafficSourceDimension, string> = {
  channel: 'seo.nav.item.channels',
  source: 'seo.webAnalytics.column.source',
  campaign: 'seo.webAnalytics.column.campaign',
};

function TrafficSourceView({ workspaceId, range, dimension }: { workspaceId: string; range: { startDate: string; endDate: string }; dimension: TrafficSourceDimension }) {
  const { t } = useTranslation();
  const query = useWebAnalyticsTrafficSources(workspaceId, dimension, range);
  return (
    <ReportCard title={t(TRAFFIC_SOURCE_TITLE_KEY[dimension] as TranslationKey)} truncated={query.data?.truncated}>
      <BreakdownTable query={query} keyLabel={t(TRAFFIC_SOURCE_COLUMN_KEY[dimension] as TranslationKey)} dimension={dimension} />
    </ReportCard>
  );
}

function GeographyView({ workspaceId, range, dimension }: { workspaceId: string; range: { startDate: string; endDate: string }; dimension: GeographyDimension }) {
  const { t } = useTranslation();
  const query = useWebAnalyticsGeography(workspaceId, dimension, range);
  const labelKey = `seo.webAnalytics.column.${dimension}`;
  return (
    <ReportCard title={t(labelKey as TranslationKey)} truncated={query.data?.truncated}>
      <BreakdownTable query={query} keyLabel={t(labelKey as TranslationKey)} dimension={dimension} />
    </ReportCard>
  );
}

function BrowsersSystemsView({ workspaceId, range, dimension }: { workspaceId: string; range: { startDate: string; endDate: string }; dimension: BrowsersSystemsDimension }) {
  const { t } = useTranslation();
  const query = useWebAnalyticsBrowsersSystems(workspaceId, dimension, range);
  const labelKey = dimension === 'browser' ? 'seo.webAnalytics.column.browser' : dimension === 'os' ? 'seo.webAnalytics.column.os' : 'seo.webAnalytics.column.device';
  return (
    <ReportCard title={t(labelKey as TranslationKey)} truncated={query.data?.truncated}>
      <BreakdownTable query={query} keyLabel={t(labelKey as TranslationKey)} dimension={dimension} />
    </ReportCard>
  );
}

// ─── Pages ────────────────────────────────────────────────────────────

function PagesTable({ query, icon: Icon, limit }: { query: ReportQuery<{ rows: Array<{ path: string; views: number }> }>; icon: React.ComponentType<{ className?: string }>; limit?: number }) {
  const { t } = useTranslation();
  const f = useReportFormat();
  if (!query.data) return <ReportPending query={query} skeleton={<SkeletonTable rows={8} columns={2} />} />;
  const { rows } = query.data;
  if (rows.length === 0) return <p data-report-empty className="py-10 text-center text-sm text-muted-foreground">{t('seo.webAnalytics.empty.noData')}</p>;
  const visibleRows = limit ? rows.slice(0, limit) : rows;
  return (
    <Table dir="ltr">
      <TableHeader>
        <TableRow>
          <TableHead className="text-left">{t('seo.webAnalytics.column.page')}</TableHead>
          <TableHead className="text-right">{t('seo.webAnalytics.column.views')}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {visibleRows.map((r) => (
          <TableRow key={r.path}>
            <TableCell className="max-w-[420px] text-left">
              <div className="flex items-center gap-2">
                <Icon className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                <span data-latin-digits className="truncate font-medium" title={prettyUrl(r.path)}>{prettyUrl(r.path)}</span>
              </div>
            </TableCell>
            <TableCell className="text-right tabular-nums">{f.compact(r.views)}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function pagesIcon(kind: 'top' | 'entry' | 'exit' | 'new'): React.ComponentType<{ className?: string }> {
  return kind === 'entry' ? LogIn : kind === 'exit' ? LogOut : kind === 'new' ? Sparkles : FileText;
}

function PagesView({ workspaceId, range, kind }: { workspaceId: string; range: { startDate: string; endDate: string }; kind: 'top' | 'entry' | 'exit' | 'new' }) {
  const { t } = useTranslation();
  const query = useWebAnalyticsPages(workspaceId, kind, range);

  return (
    <ReportCard title={t(`seo.nav.item.${kind === 'top' ? 'topPages' : kind === 'entry' ? 'entryPages' : kind === 'exit' ? 'exitPages' : 'new'}` as TranslationKey)} truncated={query.data?.truncated}>
      <PagesTable query={query} icon={pagesIcon(kind)} />
    </ReportCard>
  );
}

function ClonedPagesView({ workspaceId, range }: { workspaceId: string; range: { startDate: string; endDate: string } }) {
  const { t } = useTranslation();
  const f = useReportFormat();
  const query = useWebAnalyticsClonedPages(workspaceId, range);
  const { data } = query;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">{t('seo.nav.item.clonedPages')}</CardTitle>
        <CardDescription>{t('seo.webAnalytics.clonedPages.description')}</CardDescription>
        {data?.truncated && <TruncatedNotice />}
      </CardHeader>
      <CardContent>
        {!data ? (
          <ReportPending query={query} skeleton={<SkeletonTable rows={4} columns={2} />} />
        ) : data.rows.length === 0 ? (
          <p data-report-empty className="py-10 text-center text-sm text-muted-foreground">{t('seo.webAnalytics.clonedPages.empty')}</p>
        ) : (
          <div className="space-y-4">
            {data.rows.map((group) => (
              <div key={group.normalizedPath} className="rounded-lg border border-border/60 p-3">
                <div dir="ltr" className="mb-2 flex items-center gap-2 text-left">
                  <Copy className="h-3.5 w-3.5 text-amber-500" />
                  <span data-latin-digits className="font-medium">{prettyUrl(group.normalizedPath)}</span>
                  <Badge variant="outline" className="ms-auto text-[10px]">{f.compact(group.totalViews)} {t('seo.webAnalytics.column.views')}</Badge>
                </div>
                <div className="space-y-1">
                  {group.variants.map((v) => (
                    <div key={v.url} dir="ltr" className="flex items-center justify-between gap-3 ps-5 text-left text-xs text-muted-foreground">
                      <span data-latin-digits className="truncate font-mono">{prettyUrl(v.url)}</span>
                      <span className="tabular-nums">{f.compact(v.views)}</span>
                    </div>
                  ))}
                </div>
              </div>

            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function Possible404View({ workspaceId, range }: { workspaceId: string; range: { startDate: string; endDate: string } }) {
  const { t } = useTranslation();
  const f = useReportFormat();
  const query = useWebAnalyticsPossible404s(workspaceId, range);
  const { data } = query;

  if (!data) return <ReportPending query={query} skeleton={<SkeletonTable rows={4} columns={2} />} />;

  if (!data.available) {
    return (
      <Card className="overflow-hidden">
        <CardContent className="flex flex-col items-center justify-center gap-3 py-14 text-center">
          <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-amber-500/10 text-amber-500">
            <AlertTriangle className="h-5 w-5" />
          </span>
          <h3 className="text-base font-semibold">{t('seo.webAnalytics.possible404.needsCrawlTitle')}</h3>
          <p className="max-w-md text-sm text-muted-foreground">{t('seo.webAnalytics.possible404.needsCrawlDescription')}</p>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">{t('seo.nav.item.possible404')}</CardTitle>
        <CardDescription>{t('seo.webAnalytics.possible404.description')}</CardDescription>
        {data.truncated && <TruncatedNotice />}
      </CardHeader>
      <CardContent>
        {data.rows.length === 0 ? (
          <p data-report-empty className="py-10 text-center text-sm text-muted-foreground">{t('seo.webAnalytics.possible404.empty')}</p>
        ) : (
          <Table dir="ltr">
            <TableHeader>
              <TableRow>
                <TableHead className="text-left">{t('seo.webAnalytics.column.page')}</TableHead>
                <TableHead className="text-right">{t('seo.webAnalytics.column.status')}</TableHead>
                <TableHead className="text-right">{t('seo.webAnalytics.column.views')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.rows.map((r) => (
                <TableRow key={r.path}>
                  <TableCell data-latin-digits className="max-w-[360px] truncate text-left font-medium" title={prettyUrl(r.path)}>{prettyUrl(r.path)}</TableCell>
                  <TableCell className="text-right"><Badge variant="destructive" className="text-[10px]">{r.httpStatus}</Badge></TableCell>
                  <TableCell className="text-right tabular-nums">{f.compact(r.views)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}

function SiteStructureNodeRow({ node, depth }: { node: SiteStructureNode; depth: number }) {
  const f = useReportFormat();
  const [open, setOpen] = useState(depth < 1);
  const hasChildren = node.children.length > 0;
  return (
    <div>
      <button
        type="button"
        dir="ltr"
        onClick={() => hasChildren && setOpen((v) => !v)}
        className="flex w-full items-center gap-1.5 rounded-md py-1.5 text-left text-sm transition-colors hover:bg-muted"
        style={{ paddingLeft: `${depth * 18 + 4}px` }}
      >
        {hasChildren ? (open ? <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground" /> : <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />) : <span className="w-3.5" />}
        <Network className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
        <span data-latin-digits className="truncate font-mono text-xs">{prettyUrl(node.segment)}</span>
        <span className="ml-auto shrink-0 tabular-nums text-xs text-muted-foreground">{f.compact(node.views)}</span>
      </button>
      {hasChildren && open && (
        <div>
          {node.children.map((child) => <SiteStructureNodeRow key={child.path} node={child} depth={depth + 1} />)}
        </div>
      )}
    </div>
  );
}

function SiteStructureView({ workspaceId, range }: { workspaceId: string; range: { startDate: string; endDate: string } }) {
  const { t } = useTranslation();
  const query = useWebAnalyticsSiteStructure(workspaceId, range);
  const { data } = query;

  return (
    // Cut by its number of pages too, not only by the range's traffic.
    <ReportCard title={t('seo.nav.item.siteStructure')} truncated={data?.truncated} truncatedText={t('seo.webAnalytics.truncatedNotice')}>
      {!data ? (
        <ReportPending query={query} skeleton={<SkeletonTable rows={6} columns={1} />} />
      ) : !data.root || data.root.views === 0 ? (
        <p data-report-empty className="py-10 text-center text-sm text-muted-foreground">{t('seo.webAnalytics.empty.noData')}</p>
      ) : (
        <div>
          {data.root.children.map((child) => <SiteStructureNodeRow key={child.path} node={child} depth={0} />)}
        </div>
      )}
    </ReportCard>
  );
}

// ─── Events ───────────────────────────────────────────────────────────

function TrackedEventsTable({ query, limit }: { query: ReportQuery<{ rows: TrackedEventRow[] }>; limit?: number }) {
  const { t } = useTranslation();
  const f = useReportFormat();
  if (!query.data) return <ReportPending query={query} skeleton={<SkeletonTable rows={6} columns={4} />} />;
  const { rows } = query.data;
  if (rows.length === 0) return <p data-report-empty className="py-10 text-center text-sm text-muted-foreground">{t('seo.webAnalytics.trackedEvents.empty')}</p>;
  const visibleRows = limit ? rows.slice(0, limit) : rows;
  return (
    <Table dir="ltr">
      <TableHeader>
        <TableRow>
          <TableHead className="text-left">{t('seo.webAnalytics.column.event')}</TableHead>
          <TableHead className="text-right">{t('seo.webAnalytics.column.uniqueSessions')}</TableHead>
          <TableHead className="text-right">{t('seo.webAnalytics.column.count')}</TableHead>
          <TableHead className="text-right">{t('seo.webAnalytics.column.conversionRate')}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {visibleRows.map((r) => (
          <TableRow key={r.eventName}>
            <TableCell className="text-left font-medium">
              <span className="flex items-center gap-2"><Zap className="h-3.5 w-3.5 text-amber-500" />{r.eventName}</span>
            </TableCell>
            <TableCell className="text-right tabular-nums text-muted-foreground">{f.compact(r.uniqueSessions)}</TableCell>
            <TableCell className="text-right tabular-nums text-muted-foreground">{f.compact(r.count)}</TableCell>
            <TableCell className="text-right tabular-nums">{f.percent(r.conversionRate * 100)}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function TrackedEventsView({ workspaceId, range }: { workspaceId: string; range: { startDate: string; endDate: string } }) {
  const { t } = useTranslation();
  const query = useWebAnalyticsTrackedEvents(workspaceId, range);

  return (
    <ReportCard title={t('seo.nav.item.trackedEvents')} description={t('seo.webAnalytics.trackedEvents.description')} truncated={query.data?.truncated}>
      <TrackedEventsTable query={query} />
    </ReportCard>
  );
}

function EventPropertiesView({ workspaceId, range }: { workspaceId: string; range: { startDate: string; endDate: string } }) {
  const { t } = useTranslation();
  const f = useReportFormat();
  const eventsQuery = useWebAnalyticsTrackedEvents(workspaceId, range);
  const events = eventsQuery.data?.rows || [];
  // The picks count while this range (and this workspace) has them.
  const [eventName, setEventName] = useState<string | undefined>(undefined);
  const activeEvent = events.some((e) => e.eventName === eventName) ? eventName : events[0]?.eventName;
  const keysQuery = useWebAnalyticsEventPropertyKeys(workspaceId, activeEvent, range);
  const keys = keysQuery.data?.keys || [];
  const [propertyKey, setPropertyKey] = useState<string | undefined>(undefined);
  const activeKey = propertyKey && keys.includes(propertyKey) ? propertyKey : keys[0];
  const breakdownQuery = useWebAnalyticsEventPropertyBreakdown(workspaceId, activeEvent, activeKey, range);
  const breakdown = breakdownQuery.data;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">{t('seo.nav.item.eventProperties')}</CardTitle>
        <CardDescription>{t('seo.webAnalytics.eventProperties.description')}</CardDescription>
        {breakdown?.truncated && <TruncatedNotice />}
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {!eventsQuery.data ? (
          <ReportPending query={eventsQuery} skeleton={<SkeletonTable rows={5} columns={2} />} />
        ) : events.length === 0 ? (
          <p data-report-empty className="py-10 text-center text-sm text-muted-foreground">{t('seo.webAnalytics.trackedEvents.empty')}</p>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <Select value={activeEvent} onValueChange={(v) => { setEventName(v); setPropertyKey(undefined); }}>
                <SelectTrigger className="h-8 w-[220px] text-xs"><SelectValue placeholder={t('seo.webAnalytics.column.event')} /></SelectTrigger>
                <SelectContent>
                  {events.map((e) => <SelectItem key={e.eventName} value={e.eventName}>{e.eventName}</SelectItem>)}
                </SelectContent>
              </Select>
              {keys.length > 0 && (
                <Select value={activeKey} onValueChange={setPropertyKey}>
                  <SelectTrigger className="h-8 w-[180px] text-xs"><SelectValue placeholder={t('seo.webAnalytics.eventProperties.property')} /></SelectTrigger>
                  <SelectContent>
                    {keys.map((k) => <SelectItem key={k} value={k}>{k}</SelectItem>)}
                  </SelectContent>
                </Select>
              )}
            </div>
            {!keysQuery.data ? (
              <ReportPending query={keysQuery} skeleton={<SkeletonTable rows={5} columns={2} />} />
            ) : keys.length === 0 ? (
              <p className="py-6 text-center text-sm text-muted-foreground">{t('seo.webAnalytics.eventProperties.noProperties')}</p>
            ) : !breakdown ? (
              <ReportPending query={breakdownQuery} skeleton={<SkeletonTable rows={5} columns={2} />} />
            ) : breakdown.rows.length === 0 ? (
              <p className="py-6 text-center text-sm text-muted-foreground">{t('seo.webAnalytics.empty.noData')}</p>
            ) : (
              <Table dir="ltr">
                <TableHeader>
                  <TableRow>
                    <TableHead className="text-left">{t('seo.webAnalytics.eventProperties.value')}</TableHead>
                    <TableHead className="text-right">{t('seo.webAnalytics.column.count')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {breakdown.rows.map((r) => (
                    <TableRow key={r.value}>
                      <TableCell className="text-left font-medium">{f.propertyValue(r.value)}</TableCell>
                      <TableCell className="text-right tabular-nums">{f.compact(r.count)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}

// ─── Funnels ──────────────────────────────────────────────────────────

function FunnelsView({ workspaceId, range }: { workspaceId: string; range: { startDate: string; endDate: string } }) {
  const { t } = useTranslation();
  const { data: limitsData } = useWebAnalyticsLimits(workspaceId);
  const funnelsQuery = useFunnels(workspaceId);
  const [selectedFunnelId, setSelectedFunnelId] = useState<string | undefined>(undefined);
  const funnels = funnelsQuery.data?.funnels || [];
  // The pick counts while it is in the list: not once deleted, nor in another workspace.
  const activeFunnelId = funnels.some((f) => f.id === selectedFunnelId) ? selectedFunnelId : funnels[0]?.id;
  // A limit that was not read holds nothing back here: the server refuses what is over it.
  const maxFunnels = limitsData?.limits.web_analytics_max_funnels ?? UNLIMITED;
  const full = limitReached(funnels.length, maxFunnels);

  if (!funnelsQuery.data) return <ReportPending query={funnelsQuery} skeleton={<SkeletonTable rows={4} columns={2} />} />;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-sm font-semibold">{t('seo.nav.item.funnels')}</h3>
        <div className="flex flex-wrap items-center justify-end gap-x-3 gap-y-1.5">
          {full && <p className="text-xs text-muted-foreground">{t(maxFunnels > 0 ? 'seo.webAnalytics.funnels.planFull' : 'seo.webAnalytics.funnels.notInPlan')}</p>}
          <CreateFunnelDialog workspaceId={workspaceId} disabled={full} />
        </div>
      </div>

      {funnels.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center justify-center gap-3 py-14 text-center">
            <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-primary/10 text-primary">
              <Filter className="h-5 w-5" />
            </span>
            <h3 className="text-base font-semibold">{t('seo.webAnalytics.funnels.emptyTitle')}</h3>
            <p className="max-w-md text-sm text-muted-foreground">{t('seo.webAnalytics.funnels.emptyDescription')}</p>
          </CardContent>
        </Card>
      ) : (
        <div className="grid gap-4 lg:grid-cols-[220px_1fr]">
          <div className="flex flex-col gap-1">
            {funnels.map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setSelectedFunnelId(f.id)}
                className={`rounded-lg px-3 py-2 text-start text-sm transition-colors ${f.id === activeFunnelId ? 'bg-primary/10 font-medium text-primary' : 'text-muted-foreground hover:bg-muted'}`}
              >
                {f.name}
              </button>
            ))}
          </div>
          {activeFunnelId && <FunnelResultsPanel workspaceId={workspaceId} funnelId={activeFunnelId} range={range} />}
        </div>
      )}
    </div>
  );
}

function FunnelResultsPanel({ workspaceId, funnelId, range }: { workspaceId: string; funnelId: string; range: { startDate: string; endDate: string } }) {
  const { t } = useTranslation();
  const f = useReportFormat();
  const query = useFunnelResults(workspaceId, funnelId, range);
  const { data } = query;
  const deleteFunnel = useDeleteFunnel(workspaceId);
  const handleDelete = async () => {
    try {
      await deleteFunnel.mutateAsync(funnelId);
    } catch {
      toast.error(t('common.deleteFailed'));
    }
  };

  if (!data) return <ReportPending query={query} skeleton={<SkeletonTable rows={4} columns={1} />} />;
  const max = Math.max(...data.results.map((r) => r.sessions), 1);

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between space-y-0">
        <div>
          <CardTitle className="text-base">{data.funnel.name}</CardTitle>
          {data.truncated && <TruncatedNotice />}
        </div>
        <AlertDialog>
          <AlertDialogTrigger asChild>
            <Button variant="ghost" size="sm" className="h-7 text-muted-foreground hover:text-destructive" aria-label={t('seo.webAnalytics.funnels.delete')}>
              <Trash2 className="h-3.5 w-3.5" />
            </Button>
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{t('seo.webAnalytics.funnels.deleteConfirmTitle')}</AlertDialogTitle>
              <AlertDialogDescription>{t('seo.webAnalytics.funnels.deleteConfirmDescription')}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{t('seo.gsc.disconnectConfirm.cancel')}</AlertDialogCancel>
              <AlertDialogAction onClick={handleDelete}>{t('seo.webAnalytics.funnels.delete')}</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </CardHeader>
      <CardContent className="space-y-3">
        {data.results.map((r, i) => (
          <div key={i} className="space-y-1">
            <div className="flex items-center justify-between text-sm">
              <span className="font-medium">{f.number(i + 1)}. <bdi dir="ltr" data-latin-digits="">{r.label}</bdi></span>
              <span className="tabular-nums text-muted-foreground">
                {f.compact(r.sessions)} · {f.percent(r.conversionFromStart)}
              </span>
            </div>
            <div data-chart-meter="funnel" className="h-2 w-full overflow-hidden rounded-full bg-muted">
              <div data-chart-meter-fill="" data-zero={r.sessions > 0 ? undefined : ''} className="h-full rounded-full bg-primary transition-all" style={{ width: `${(r.sessions / max) * 100}%` }} />
            </div>
            {i > 0 && <p className="text-[11px] text-muted-foreground">{t('seo.webAnalytics.funnels.conversionFromPrevious', { percent: f.number(r.conversionFromPrevious) })}</p>}
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

function CreateFunnelDialog({ workspaceId, disabled }: { workspaceId: string; disabled: boolean }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [steps, setSteps] = useState<FunnelStep[]>([
    { type: 'pageview', matcher: 'contains', value: '' },
    { type: 'pageview', matcher: 'contains', value: '' },
  ]);
  const createFunnel = useCreateFunnel(workspaceId);

  const updateStep = (i: number, patch: Partial<FunnelStep>) => {
    setSteps((prev) => prev.map((s, idx) => (idx === i ? { ...s, ...patch } as FunnelStep : s)));
  };
  const addStep = () => setSteps((prev) => [...prev, { type: 'pageview', matcher: 'contains', value: '' }]);
  // The server refuses a funnel with a blank step.
  const stepsFilled = steps.every((s) => (s.type === 'pageview' ? s.value : s.eventName).trim() !== '');
  const removeStep = (i: number) => setSteps((prev) => prev.filter((_, idx) => idx !== i));

  const handleCreate = async () => {
    try {
      await createFunnel.mutateAsync({ name, steps });
      toast.success(t('seo.webAnalytics.funnels.created'));
      setOpen(false);
      setName('');
      setSteps([{ type: 'pageview', matcher: 'contains', value: '' }, { type: 'pageview', matcher: 'contains', value: '' }]);
    } catch (err) {
      toast.error(webAnalyticsErrorMessage(err, t));
    }
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button size="sm" className="gap-1.5" disabled={disabled}>
          <Plus className="h-3.5 w-3.5" />{t('seo.webAnalytics.funnels.create')}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-lg">
        <DialogHeader><DialogTitle>{t('seo.webAnalytics.funnels.create')}</DialogTitle></DialogHeader>
        <div className="flex flex-col gap-4">
          <Input value={name} onChange={(e) => setName(e.target.value)} placeholder={t('seo.webAnalytics.funnels.namePlaceholder')} />
          <div className="flex flex-col gap-3">
            {steps.map((step, i) => (
              <div key={i} className="flex items-center gap-2 rounded-lg border border-border/60 p-2">
                <span className="w-5 shrink-0 text-center text-xs font-semibold text-muted-foreground">{i + 1}</span>
                <Tabs value={step.type} onValueChange={(v) => updateStep(i, v === 'event' ? { type: 'event', eventName: '' } : { type: 'pageview', matcher: 'contains', value: '' })}>
                  <TabsList className="h-8">
                    <TabsTrigger value="pageview" className="text-xs">{t('seo.webAnalytics.funnels.pageview')}</TabsTrigger>
                    <TabsTrigger value="event" className="text-xs">{t('seo.webAnalytics.funnels.event')}</TabsTrigger>
                  </TabsList>
                </Tabs>
                {step.type === 'pageview' ? (
                  <Input dir="ltr" className="h-8 flex-1 text-xs" value={step.value} onChange={(e) => updateStep(i, { value: e.target.value } as Partial<FunnelStep>)} placeholder="/checkout" />
                ) : (
                  <Input dir="ltr" className="h-8 flex-1 text-xs" value={step.eventName} onChange={(e) => updateStep(i, { eventName: e.target.value } as Partial<FunnelStep>)} placeholder="signup_completed" />
                )}
                {steps.length > 2 && (
                  <Button variant="ghost" size="sm" className="h-8 w-8 shrink-0 p-0 text-muted-foreground" aria-label={`${t('common.delete')} ${i + 1}`} onClick={() => removeStep(i)}>
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                )}
              </div>
            ))}
            {steps.length < 10 && (
              <Button variant="outline" size="sm" className="gap-1.5 self-start" onClick={addStep}>
                <Plus className="h-3.5 w-3.5" />{t('seo.webAnalytics.funnels.addStep')}
              </Button>
            )}
          </div>
        </div>
        <DialogFooter>
          <Button onClick={handleCreate} disabled={createFunnel.isPending || !name.trim() || !stepsFilled}>
            {t('seo.webAnalytics.funnels.save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
