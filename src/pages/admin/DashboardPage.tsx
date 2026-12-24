/**
 * Super Admin → Dashboard: the platform at a glance.
 *
 * A header with the platform's state (alerts, workspaces at risk), the
 * reporting period and refresh; four key figures; conversation activity
 * beside workspace health; alerts, performance and the platform's setup;
 * the newest users and workspaces with their photos and logos; the audit
 * trail and quick navigation. Every figure comes from the platform's own
 * reporting endpoints and refreshes on its own.
 */
import { useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Area, AreaChart, CartesianGrid, Cell, Pie, PieChart, ResponsiveContainer, Tooltip as ChartTooltip, XAxis, YAxis } from 'recharts';
import { Card } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';
import { Skeleton } from '@/components/ui/skeleton';
import { useAdminAuditLogs, useAdminFeatureFlags, useAdminProfileCount, useAdminProfiles, useAdminWorkspaceCount, useAdminWorkspaces } from '@/hooks/useAdmin';
import { fetchActiveAlerts } from '@/lib/admin-alerts-api';
import { fetchPerfSummary } from '@/lib/admin-perf-api';
import { fetchBusinessMetrics, fetchSla, fetchWorkspaceHealth, type Range as ReliabilityRange } from '@/lib/admin-reliability-api';
import {
  Activity, AlertTriangle, ArrowUpRight, BarChart3, BellRing, Building2, CheckCircle2, ChevronRight, Clock3, CreditCard,
  Flag, Gauge, HeartPulse, MessageSquare, Plug, RefreshCw, Settings2, ShieldCheck, TrendingUp, UserRoundPlus, Users,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { useTranslation, type TranslationKey } from '@/i18n';
import { ReadPending } from '@/components/common/ReadPending';
import { pollState } from '@/lib/queryRetry';
import { valueAxisWidth } from '@/lib/chartAxis';
import { cn } from '@/lib/utils';
import { trailActionWords, trailEntityWords } from '@/lib/adminTrailWords';
import { OperatorAvatar } from '@/components/ui/operator-avatar';
import { WorkspaceMark } from '@/components/ui/workspace-mark';
import { WorkspaceBadge } from '@/components/admin/AdminUi';
import { useProviderStates } from '@/features/providers/useProviderStates';
import { AiHealthBanner } from '@/features/aiModels/AiHealthBanner';

type DashboardRange = '24h' | '7d' | '30d';
type Tone = 'primary' | 'violet' | 'emerald' | 'amber' | 'sky' | 'rose';
const HEALTH_COLORS = ['hsl(var(--success, 142 71% 45%))', 'hsl(38 92% 50%)', 'hsl(var(--destructive))'];
const TONE: Record<Tone, string> = {
  primary: 'bg-primary/10 text-primary',
  violet: 'bg-violet-500/10 text-violet-600 dark:text-violet-400',
  emerald: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400',
  amber: 'bg-amber-500/10 text-amber-600 dark:text-amber-400',
  sky: 'bg-sky-500/10 text-sky-600 dark:text-sky-400',
  rose: 'bg-rose-500/10 text-rose-600 dark:text-rose-400',
};
const TOOLTIP_STYLE = { background: 'hsl(var(--popover))', border: '1px solid hsl(var(--border))', borderRadius: 10, fontSize: 12, boxShadow: '0 8px 24px rgb(0 0 0 / 0.08)' };

function numberValue(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function formatDuration(seconds: number | null | undefined, locale: string, t: (key: TranslationKey, vars?: Record<string, string | number>) => string) {
  if (seconds == null || !Number.isFinite(seconds)) return '—';
  if (seconds < 60) return t('admin.dashboard.units.seconds' as TranslationKey, { value: Math.round(seconds) });
  if (seconds < 3600) return t('admin.dashboard.units.minutes' as TranslationKey, { value: Math.round(seconds / 60) });
  return t('admin.dashboard.units.hours' as TranslationKey, { value: new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(seconds / 3600) });
}

export default function AdminDashboardPage() {
  const { t, locale, dir } = useTranslation();
  const [range, setRange] = useState<DashboardRange>('24h');
  const number = useMemo(() => new Intl.NumberFormat(locale), [locale]);
  const percent = useMemo(() => new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }), [locale]);
  const dateLocale = locale === 'fa' ? 'fa-IR' : locale === 'tr' ? 'tr-TR' : 'en-US';

  const userCountQ = useAdminProfileCount();
  const workspaceCountQ = useAdminWorkspaceCount();
  const usersQ = useAdminProfiles(5, 0, '', 'newest');
  const workspacesQ = useAdminWorkspaces(5, 0, '', 'newest');
  const flagsQ = useAdminFeatureFlags();
  const providerStates = useProviderStates();
  const providersQ = providerStates.query;
  const auditQ = useAdminAuditLogs({ limit: 8 });
  const businessQ = useQuery({ queryKey: ['admin-dashboard', 'business', range], queryFn: () => fetchBusinessMetrics(range as ReliabilityRange), refetchInterval: 60_000 });
  const slaQ = useQuery({ queryKey: ['admin-dashboard', 'sla', range], queryFn: () => fetchSla(range as ReliabilityRange), refetchInterval: 60_000 });
  const healthQ = useQuery({ queryKey: ['admin-dashboard', 'workspace-health'], queryFn: fetchWorkspaceHealth, refetchInterval: 60_000 });
  const alertsQ = useQuery({ queryKey: ['admin-dashboard', 'active-alerts'], queryFn: fetchActiveAlerts, refetchInterval: 30_000 });
  const perfQ = useQuery({ queryKey: ['admin-dashboard', 'performance'], queryFn: () => fetchPerfSummary('24h'), refetchInterval: 60_000 });

  const allQueries = [userCountQ, workspaceCountQ, usersQ, workspacesQ, flagsQ, providersQ, auditQ, businessQ, slaQ, healthQ, alertsQ, perfQ];
  const isRefreshing = allQueries.some((query) => query.isFetching);
  const hasUnavailableData = allQueries.some((query) => pollState(query).isError);
  const lastUpdatedAt = Math.max(...allQueries.map((query) => query.dataUpdatedAt || 0));
  const refresh = () => Promise.all(allQueries.map((query) => query.refetch()));
  const business = businessQ.data?.summary;
  const sla = slaQ.data?.summary;
  const workspaceHealth = healthQ.data;
  const activeAlerts = alertsQ.data?.active ?? [];
  const criticalAlerts = activeAlerts.filter((alert) => alert.severity === 'critical').length;
  const warningAlerts = activeAlerts.filter((alert) => alert.severity === 'warn').length;
  const atRiskCount = workspaceHealth?.counts.at_risk ?? 0;
  const warningWorkspaceCount = workspaceHealth?.counts.warning ?? 0;
  const flags = flagsQ.data ?? [];
  const enabledFlags = flags.filter((flag: { enabled?: unknown; value?: unknown }) => flag.enabled === true || flag.value === true).length;
  const resolutionRate = business?.new_conversations ? Math.min(100, (business.resolved_conversations / business.new_conversations) * 100) : 0;
  const platformState = hasUnavailableData ? 'unavailable' : criticalAlerts > 0 ? 'critical' : warningAlerts > 0 || atRiskCount > 0 || warningWorkspaceCount > 0 ? 'attention' : 'healthy';

  const chartData = useMemo(() => {
    const buckets = new Map<string, { timestamp: number; label: string; conversations: number; resolved: number }>();
    for (const row of businessQ.data?.rows ?? []) {
      const date = new Date(row.bucket_hour);
      if (Number.isNaN(date.getTime())) continue;
      // A day is the reader's calendar day, the one its label names.
      const key = range === '24h' ? `${date.getUTCFullYear()}-${date.getUTCMonth()}-${date.getUTCDate()}-${date.getUTCHours()}` : `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
      const existing = buckets.get(key) ?? {
        timestamp: date.getTime(),
        label: new Intl.DateTimeFormat(dateLocale, range === '24h' ? { hour: '2-digit', minute: '2-digit' } : { month: 'short', day: 'numeric' }).format(date),
        conversations: 0,
        resolved: 0,
      };
      existing.timestamp = Math.min(existing.timestamp, date.getTime());
      existing.conversations += numberValue(row.new_conversations);
      existing.resolved += numberValue(row.resolved_conversations);
      buckets.set(key, existing);
    }
    return Array.from(buckets.values()).sort((a, b) => a.timestamp - b.timestamp);
  }, [businessQ.data?.rows, dateLocale, range]);

  const healthData = [
    { name: t('admin.dashboard.health.healthy' as TranslationKey), value: workspaceHealth?.counts.healthy ?? 0 },
    { name: t('admin.dashboard.health.warning' as TranslationKey), value: warningWorkspaceCount },
    { name: t('admin.dashboard.health.atRisk' as TranslationKey), value: atRiskCount },
  ];
  const trackedHealth = healthData.reduce((sum, item) => sum + item.value, 0);
  const perfTotals = useMemo(() => {
    const rows = perfQ.data?.rows ?? [];
    const requestCount = rows.reduce((sum, row) => sum + numberValue(row.count), 0);
    const errorCount = rows.reduce((sum, row) => sum + numberValue(row.error_count), 0);
    return { requestCount, errorRate: requestCount ? (errorCount / requestCount) * 100 : 0, p95: rows.length ? Math.max(...rows.map((row) => numberValue(row.p95))) : null };
  }, [perfQ.data?.rows]);

  const fmt = (value: number | null | undefined) => (value == null ? '—' : number.format(value));
  const shortDate = (value: string | null | undefined) => (value ? new Intl.DateTimeFormat(dateLocale, { dateStyle: 'medium' }).format(new Date(value)) : '—');
  /** What stands where a read has no answer: a figure is a dash, a list its skeleton or the failure with a retry. */
  const unread = (query: Parameters<typeof pollState>[0], skeleton: ReactNode) => <ReadPending query={pollState(query)} skeleton={skeleton} />;
  const quickActions = [
    { key: 'users', href: '/admin/users', icon: UserRoundPlus }, { key: 'workspaces', href: '/admin/workspaces', icon: Building2 },
    { key: 'observability', href: '/admin/observability', icon: BarChart3 }, { key: 'billing', href: '/admin/billing', icon: CreditCard },
    { key: 'providers', href: '/admin/providers', icon: Plug }, { key: 'settings', href: '/admin/widget-settings', icon: Settings2 },
  ] as const;

  return (
    <div className="space-y-6 pb-8">
      {/* A dead AI model, a rejected key or an empty quota (owner decision 8). */}
      <AiHealthBanner />

      {/* Header */}
      <header className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div className="min-w-0 space-y-1.5">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-2xl font-bold tracking-tight text-foreground">{t('admin.dashboard.title' as TranslationKey)}</h1>
            {/* "Healthy" is said from the alerts and the workspaces' health, not before they are read. */}
            {(platformState !== 'healthy' || (alertsQ.data && workspaceHealth)) && <PlatformStatus state={platformState} t={t} />}
          </div>
          <p className="text-sm text-muted-foreground">{t('admin.dashboard.subtitle' as TranslationKey)}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="hidden items-center gap-1.5 text-xs text-muted-foreground sm:inline-flex">
            <Clock3 className="h-3.5 w-3.5" />
            {lastUpdatedAt ? t('admin.dashboard.updatedAt' as TranslationKey, { date: new Intl.DateTimeFormat(dateLocale, { hour: '2-digit', minute: '2-digit' }).format(lastUpdatedAt) }) : t('admin.dashboard.loading' as TranslationKey)}
          </span>
          <div role="radiogroup" aria-label={t('admin.dashboard.rangeLabel' as TranslationKey)} className="inline-flex flex-1 rounded-lg border bg-background p-0.5 shadow-sm sm:flex-none">
            {(['24h', '7d', '30d'] as const).map((value) => (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={range === value}
                onClick={() => setRange(value)}
                className={cn('flex-1 rounded-md px-3 py-1.5 text-xs font-medium transition-colors sm:flex-none', range === value ? 'bg-primary text-primary-foreground shadow-sm' : 'text-muted-foreground hover:bg-muted hover:text-foreground')}
              >
                {t(`admin.dashboard.ranges.${value}` as TranslationKey)}
              </button>
            ))}
          </div>
          <Button variant="outline" size="sm" className="h-9 gap-2 bg-background" onClick={refresh} disabled={isRefreshing}>
            <RefreshCw className={cn('h-4 w-4', isRefreshing && 'animate-spin')} />
            {t('admin.dashboard.refresh' as TranslationKey)}
          </Button>
        </div>
      </header>

      {/* Key figures */}
      <section className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
        <KpiCard href="/admin/users" icon={Users} tone="primary" label={t('admin.dashboard.stats.users' as TranslationKey)} value={fmt(userCountQ.data)} loading={userCountQ.isLoading} foot={t('admin.dashboard.kpi.allTime' as TranslationKey)} />
        <KpiCard href="/admin/workspaces" icon={Building2} tone="violet" label={t('admin.dashboard.stats.workspaces' as TranslationKey)} value={fmt(workspaceCountQ.data)} loading={workspaceCountQ.isLoading} foot={t('admin.dashboard.kpi.allTime' as TranslationKey)} />
        <KpiCard icon={MessageSquare} tone="sky" label={t('admin.dashboard.business.conversations' as TranslationKey)} value={fmt(businessQ.data ? business?.new_conversations ?? 0 : null)} loading={businessQ.isLoading} foot={t(`admin.dashboard.ranges.${range}` as TranslationKey)} />
        <KpiCard icon={CheckCircle2} tone="emerald" label={t('admin.dashboard.business.resolutionRate' as TranslationKey)} value={businessQ.data ? `${percent.format(resolutionRate)}%` : '—'} loading={businessQ.isLoading} foot={t('admin.dashboard.business.resolvedCount' as TranslationKey, { count: fmt(businessQ.data ? business?.resolved_conversations ?? 0 : null) })} progress={businessQ.data ? resolutionRate : undefined} />
      </section>

      {/* Activity and health */}
      <section className="grid gap-4 xl:grid-cols-3">
        <Panel
          className="xl:col-span-2"
          icon={TrendingUp}
          tone="primary"
          title={t('admin.dashboard.activity.title' as TranslationKey)}
          description={t('admin.dashboard.activity.description' as TranslationKey)}
          action={<PanelLink to="/admin/observability">{t('admin.dashboard.viewDetails' as TranslationKey)}</PanelLink>}
        >
          <div className="mb-3 flex flex-wrap gap-4 text-xs text-muted-foreground">
            <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-primary" />{t('admin.dashboard.activity.newConversations' as TranslationKey)}</span>
            <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-violet-500" />{t('admin.dashboard.activity.resolved' as TranslationKey)}</span>
          </div>
          {!businessQ.data ? unread(businessQ, <Skeleton className="h-[260px] w-full rounded-xl" />) : chartData.length ? (
            <div className="h-[260px] w-full" dir="ltr">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={chartData} margin={{ top: 6, right: 6, left: 0, bottom: 0 }}>
                  <defs>
                    <linearGradient id="dashboardConversationFill" x1="0" y1="0" x2="0" y2="1"><stop offset="5%" stopColor="hsl(var(--primary))" stopOpacity={0.28} /><stop offset="95%" stopColor="hsl(var(--primary))" stopOpacity={0} /></linearGradient>
                    <linearGradient id="dashboardResolvedFill" x1="0" y1="0" x2="0" y2="1"><stop offset="5%" stopColor="#8b5cf6" stopOpacity={0.22} /><stop offset="95%" stopColor="#8b5cf6" stopOpacity={0} /></linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" vertical={false} />
                  <XAxis dataKey="label" tick={{ fill: 'hsl(var(--muted-foreground))', fontSize: 11 }} axisLine={false} tickLine={false} minTickGap={24} />
                  <YAxis allowDecimals={false} tick={{ fill: 'hsl(var(--muted-foreground))', fontSize: 11 }} axisLine={false} tickLine={false} width={valueAxisWidth(chartData.flatMap((d) => [d.conversations, d.resolved]), 11)} />
                  <ChartTooltip contentStyle={TOOLTIP_STYLE} />
                  <Area type="monotone" dataKey="conversations" name={t('admin.dashboard.activity.newConversations' as TranslationKey)} stroke="hsl(var(--primary))" strokeWidth={2} fill="url(#dashboardConversationFill)" />
                  <Area type="monotone" dataKey="resolved" name={t('admin.dashboard.activity.resolved' as TranslationKey)} stroke="#8b5cf6" strokeWidth={2} fill="url(#dashboardResolvedFill)" />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          ) : <EmptyState icon={BarChart3} text={t('admin.dashboard.activity.empty' as TranslationKey)} />}
          <div className="mt-4 grid grid-cols-3 divide-x rounded-xl border bg-muted/30 rtl:divide-x-reverse">
            <Figure label={t('admin.dashboard.business.messages' as TranslationKey)} value={fmt(businessQ.data ? business?.messages_sent ?? 0 : null)} />
            <Figure label={t('admin.dashboard.business.firstResponse' as TranslationKey)} value={formatDuration(business?.avg_first_response_p50, locale, t)} />
            <Figure label={t('admin.dashboard.kpi.firstResponseP95' as TranslationKey)} value={formatDuration(business?.avg_first_response_p95, locale, t)} />
          </div>
        </Panel>

        <Panel icon={HeartPulse} tone="emerald" title={t('admin.dashboard.health.title' as TranslationKey)} description={t('admin.dashboard.health.description' as TranslationKey)}>
          {!workspaceHealth ? unread(healthQ, <Skeleton className="mx-auto h-[180px] w-[180px] rounded-full" />) : trackedHealth > 0 ? (
            <div className="relative mx-auto h-[190px] max-w-[240px]" dir="ltr">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie data={healthData} dataKey="value" nameKey="name" innerRadius={62} outerRadius={82} paddingAngle={2} stroke="none" startAngle={90} endAngle={-270}>
                    {healthData.map((entry, index) => <Cell key={entry.name} fill={HEALTH_COLORS[index]} />)}
                  </Pie>
                  <ChartTooltip contentStyle={TOOLTIP_STYLE} />
                </PieChart>
              </ResponsiveContainer>
              <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
                <span className="text-2xl font-bold tabular-nums text-foreground">{number.format(trackedHealth)}</span>
                <span className="text-[11px] text-muted-foreground">{t('admin.dashboard.health.tracked' as TranslationKey)}</span>
              </div>
            </div>
          ) : <EmptyState icon={HeartPulse} text={t('admin.dashboard.health.empty' as TranslationKey)} compact />}
          <ul className="mt-4 space-y-2">
            {healthData.map((item, index) => (
              <li key={item.name} className="flex items-center gap-2.5 text-sm">
                <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: HEALTH_COLORS[index] }} />
                <span className="flex-1 text-muted-foreground">{item.name}</span>
                <span className="font-semibold tabular-nums">{workspaceHealth ? number.format(item.value) : '—'}</span>
                <span className="w-12 text-end text-xs text-muted-foreground tabular-nums">{trackedHealth ? `${percent.format((item.value / trackedHealth) * 100)}%` : '—'}</span>
              </li>
            ))}
          </ul>
        </Panel>
      </section>

      {/* Alerts, performance, platform setup */}
      <section className="grid gap-4 lg:grid-cols-2 xl:grid-cols-3">
        <Panel
          icon={BellRing}
          tone={criticalAlerts ? 'rose' : 'amber'}
          title={t('admin.dashboard.alerts.title' as TranslationKey)}
          description={t('admin.dashboard.alerts.description' as TranslationKey)}
          action={<Badge variant={criticalAlerts ? 'destructive' : 'secondary'} className="tabular-nums">{alertsQ.data ? number.format(activeAlerts.length) : '—'}</Badge>}
          footer={<PanelLink to="/admin/observability">{t('admin.dashboard.alerts.manage' as TranslationKey)}</PanelLink>}
        >
          {!alertsQ.data ? unread(alertsQ, <ListSkeleton />) : activeAlerts.length ? (
            <ul className="divide-y">
              {activeAlerts.slice(0, 5).map((alert) => (
                <li key={alert.id} className="flex items-center gap-3 py-2.5">
                  <span className={cn('flex h-8 w-8 shrink-0 items-center justify-center rounded-lg', alert.severity === 'critical' ? TONE.rose : TONE.amber)}><AlertTriangle className="h-4 w-4" /></span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-mono text-xs font-medium" dir="ltr" data-latin-digits="">{alert.rule_slug}</p>
                    <p className="text-[11px] text-muted-foreground">{new Intl.DateTimeFormat(dateLocale, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(alert.fired_at))}</p>
                  </div>
                  <Badge variant={alert.severity === 'critical' ? 'destructive' : 'outline'}>{t(`admin.dashboard.alerts.${alert.severity}` as TranslationKey)}</Badge>
                </li>
              ))}
            </ul>
          ) : <EmptyState icon={ShieldCheck} text={t('admin.dashboard.alerts.empty' as TranslationKey)} compact positive />}
        </Panel>

        <Panel icon={Gauge} tone="sky" title={t('admin.dashboard.performance.title' as TranslationKey)} description={t('admin.dashboard.performance.description' as TranslationKey)}>
          <div className="grid grid-cols-3 gap-2">
            <PerformanceMetric label={t('admin.dashboard.performance.uptime' as TranslationKey)} value={sla?.uptime_pct == null ? '—' : `${percent.format(sla.uptime_pct)}%`} state={sla?.uptime_pct == null ? 'none' : sla.uptime_pct >= 99 ? 'good' : 'bad'} />
            <PerformanceMetric label={t('admin.dashboard.performance.p95' as TranslationKey)} value={perfTotals.p95 == null ? '—' : `${number.format(Math.round(perfTotals.p95))} ms`} state={perfTotals.p95 == null ? 'none' : perfTotals.p95 < 500 ? 'good' : 'bad'} />
            <PerformanceMetric label={t('admin.dashboard.performance.errorRate' as TranslationKey)} value={perfQ.data ? `${percent.format(perfTotals.errorRate)}%` : '—'} state={perfTotals.requestCount === 0 ? 'none' : perfTotals.errorRate < 1 ? 'good' : 'bad'} />
          </div>
          <div className="mt-4">
            <div className="mb-1.5 flex items-center justify-between text-xs">
              <span className="text-muted-foreground">{t('admin.dashboard.performance.realtime' as TranslationKey)}</span>
              <span className="font-semibold tabular-nums">{sla?.realtime_availability_pct == null ? '—' : `${percent.format(sla.realtime_availability_pct)}%`}</span>
            </div>
            <Progress value={sla?.realtime_availability_pct ?? 0} className="h-1.5" />
          </div>
          <dl className="mt-4 grid grid-cols-3 gap-2 border-t pt-3 text-center">
            <SmallMetric label={t('admin.dashboard.performance.requests' as TranslationKey)} value={fmt(perfQ.data ? perfTotals.requestCount : null)} />
            <SmallMetric label={t('admin.dashboard.performance.failovers' as TranslationKey)} value={fmt(slaQ.data ? sla?.failover_count ?? 0 : null)} />
            <SmallMetric label={t('admin.dashboard.performance.recovery' as TranslationKey)} value={formatDuration(sla?.mean_failover_recovery_seconds, locale, t)} />
          </dl>
        </Panel>

        <Panel icon={Settings2} tone="violet" className="lg:col-span-2 xl:col-span-1" title={t('admin.dashboard.setup.title' as TranslationKey)} description={t('admin.dashboard.setup.description' as TranslationKey)}>
          <div className="grid grid-cols-2 gap-2">
            <SetupTile to="/admin/providers" icon={Plug} label={t('admin.dashboard.stats.activeProviders' as TranslationKey)} value={providersQ.isLoading ? '…' : `${fmt(providerStates.configured)} / ${number.format(providerStates.total)}`} />
            <SetupTile to="/admin/feature-flags" icon={Flag} label={t('admin.dashboard.stats.enabledFlags' as TranslationKey)} value={!flagsQ.data ? (flagsQ.isLoading ? '…' : '—') : `${number.format(enabledFlags)} / ${number.format(flags.length)}`} />
          </div>
          <p className="mb-2 mt-4 text-xs font-medium text-muted-foreground">{t('admin.dashboard.quick.title' as TranslationKey)}</p>
          <div className="grid grid-cols-2 gap-1.5">
            {quickActions.map((action) => (
              <Link key={action.key} to={action.href} className="group flex items-center gap-2 rounded-lg border bg-background px-2.5 py-2 text-sm transition-colors hover:border-primary/30 hover:bg-primary/5">
                <action.icon className="h-4 w-4 shrink-0 text-muted-foreground group-hover:text-primary" />
                <span className="truncate">{t(`admin.dashboard.quick.${action.key}` as TranslationKey)}</span>
              </Link>
            ))}
          </div>
        </Panel>
      </section>

      {/* Newest users and workspaces */}
      <section className="grid gap-4 xl:grid-cols-2">
        <Panel
          icon={Users}
          tone="primary"
          title={t('admin.dashboard.recentUsers.title' as TranslationKey)}
          description={t('admin.dashboard.recentUsers.description' as TranslationKey)}
          action={<PanelLink to="/admin/users">{t('admin.dashboard.viewAll' as TranslationKey)}</PanelLink>}
          flush
        >
          {!usersQ.data ? unread(usersQ, <div className="px-5 pb-5"><ListSkeleton /></div>) : usersQ.data?.length ? (
            <ul className="divide-y">
              {usersQ.data.map((user) => (
                <li key={user.id}>
                  <Link to={`/admin/users?user=${user.id}`} className="group flex items-center gap-3 px-5 py-3 transition-colors hover:bg-muted/40">
                    <span className="relative shrink-0">
                      <OperatorAvatar src={user.avatar_url} alt={user.full_name || user.email || ''} className="h-9 w-9" tone="tint" />
                      {user.workspace_logo_url && <WorkspaceBadge logoUrl={user.workspace_logo_url} />}
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium">{user.full_name || user.email}</p>
                      <p className="truncate text-xs text-muted-foreground" dir="ltr" data-latin-digits="" style={{ textAlign: dir === 'rtl' ? 'right' : 'left' }}>{user.email}</p>
                    </div>
                    <div className="shrink-0 text-end">
                      <p className="text-xs font-medium tabular-nums">{t('admin.dashboard.recentUsers.workspaceCount' as TranslationKey, { count: number.format(user.workspace_count) })}</p>
                      <p className="text-[11px] text-muted-foreground">{shortDate(user.created_at)}</p>
                    </div>
                    <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground/40 group-hover:text-foreground rtl:rotate-180" />
                  </Link>
                </li>
              ))}
            </ul>
          ) : <div className="px-5 pb-5"><EmptyState icon={Users} text={t('admin.dashboard.recentUsers.empty' as TranslationKey)} compact /></div>}
        </Panel>

        <Panel
          icon={Building2}
          tone="violet"
          title={t('admin.dashboard.recentWorkspaces.title' as TranslationKey)}
          description={t('admin.dashboard.recentWorkspaces.description' as TranslationKey)}
          action={<PanelLink to="/admin/workspaces">{t('admin.dashboard.viewAll' as TranslationKey)}</PanelLink>}
          flush
        >
          {!workspacesQ.data ? unread(workspacesQ, <div className="px-5 pb-5"><ListSkeleton /></div>) : workspacesQ.data?.length ? (
            <ul className="divide-y">
              {workspacesQ.data.map((workspace) => (
                <li key={workspace.id}>
                  <Link to={`/admin/workspaces?id=${workspace.id}`} className="group flex items-center gap-3 px-5 py-3 transition-colors hover:bg-muted/40">
                    <WorkspaceMark logoUrl={workspace.logo_url} className="h-9 w-9 shrink-0 rounded-xl bg-violet-500/10 text-violet-600 ring-1 ring-border" imageClassName="h-full w-full object-cover" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium">{workspace.name}</p>
                      <p className="truncate text-xs text-muted-foreground">{workspace.owner_full_name || <span dir="ltr" data-latin-digits="">{workspace.owner_email}</span>}</p>
                    </div>
                    <div className="hidden shrink-0 items-center gap-3 text-xs text-muted-foreground tabular-nums sm:flex">
                      <span className="inline-flex items-center gap-1" title={t('admin.dashboard.recentWorkspaces.members' as TranslationKey, { count: number.format(workspace.member_count) })}><Users className="h-3.5 w-3.5" />{number.format(workspace.member_count)}</span>
                      <span className="inline-flex items-center gap-1" title={t('admin.dashboard.recentWorkspaces.conversations' as TranslationKey, { count: number.format(workspace.conversation_count) })}><MessageSquare className="h-3.5 w-3.5" />{number.format(workspace.conversation_count)}</span>
                    </div>
                    <span className="hidden shrink-0 text-[11px] text-muted-foreground md:inline">{shortDate(workspace.created_at)}</span>
                    <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground/40 group-hover:text-foreground rtl:rotate-180" />
                  </Link>
                </li>
              ))}
            </ul>
          ) : <div className="px-5 pb-5"><EmptyState icon={Building2} text={t('admin.dashboard.recentWorkspaces.empty' as TranslationKey)} compact /></div>}
        </Panel>
      </section>

      {/* Audit trail */}
      <Panel
        icon={Activity}
        tone="primary"
        title={t('admin.dashboard.audit.title' as TranslationKey)}
        description={t('admin.dashboard.audit.description' as TranslationKey)}
        action={<PanelLink to="/admin/audit-logs">{t('admin.dashboard.viewAll' as TranslationKey)}</PanelLink>}
        flush
      >
        {!auditQ.data ? unread(auditQ, <div className="px-5 pb-5"><ListSkeleton /></div>) : auditQ.data?.logs.length ? (
          <ol className="divide-y">
            {auditQ.data.logs.slice(0, 8).map((log) => (
              <li key={log.id} className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 px-5 py-2.5 sm:grid-cols-[auto_minmax(0,1fr)_minmax(0,14rem)_auto]">
                <span className="h-2 w-2 rounded-full bg-primary/70" />
                <div className="min-w-0">
                  <p className="truncate text-xs text-foreground">{trailActionWords(t, log.action)}</p>
                  <p className="truncate text-[11px] text-muted-foreground">{log.entity_type ? trailEntityWords(t, log.entity_type) : t('admin.dashboard.audit.platform' as TranslationKey)}</p>
                </div>
                <p className="hidden truncate text-xs text-muted-foreground sm:block">{log.actor_name || log.actor_email || log.workspace_name || ''}</p>
                <span className="text-[11px] text-muted-foreground tabular-nums">{log.created_at ? new Intl.DateTimeFormat(dateLocale, { dateStyle: 'short', timeStyle: 'short' }).format(new Date(log.created_at)) : '—'}</span>
              </li>
            ))}
          </ol>
        ) : <div className="px-5 pb-5"><EmptyState icon={Activity} text={t('admin.dashboard.audit.empty' as TranslationKey)} compact /></div>}
      </Panel>
    </div>
  );
}

/* ─── Building blocks ─── */

function PlatformStatus({ state, t }: { state: 'healthy' | 'attention' | 'critical' | 'unavailable'; t: (key: TranslationKey) => string }) {
  const styles = {
    healthy: 'border-emerald-500/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400',
    attention: 'border-amber-500/25 bg-amber-500/10 text-amber-700 dark:text-amber-400',
    critical: 'border-destructive/25 bg-destructive/10 text-destructive',
    unavailable: 'border-border bg-muted text-muted-foreground',
  };
  const dot = { healthy: 'bg-emerald-500', attention: 'bg-amber-500', critical: 'bg-destructive', unavailable: 'bg-muted-foreground' };
  return (
    <span className={cn('inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium', styles[state])}>
      <span className="relative flex h-2 w-2">
        {state !== 'unavailable' && <span className={cn('absolute inline-flex h-full w-full animate-ping rounded-full opacity-60', dot[state])} />}
        <span className={cn('relative inline-flex h-2 w-2 rounded-full', dot[state])} />
      </span>
      {t(`admin.dashboard.platform.${state}` as TranslationKey)}
    </span>
  );
}

function KpiCard({
  icon: Icon, tone, label, value, foot, href, loading, progress,
}: { icon: LucideIcon; tone: Tone; label: string; value: string; foot: string; href?: string; loading?: boolean; progress?: number }) {
  const body = (
    <Card className={cn('h-full p-3.5 shadow-sm transition-all sm:p-5', href && 'group-hover:-translate-y-0.5 group-hover:border-primary/30 group-hover:shadow-md')}>
      <div className="flex items-start justify-between gap-3">
        <p className="min-w-0 text-xs text-muted-foreground sm:text-sm">{label}</p>
        <span className={cn('flex h-8 w-8 shrink-0 sm:h-9 sm:w-9 items-center justify-center rounded-xl', TONE[tone])}><Icon className="h-[18px] w-[18px]" /></span>
      </div>
      {loading ? <Skeleton className="mt-2 h-8 w-24" /> : <p className="mt-1 text-2xl font-bold tracking-tight tabular-nums sm:text-3xl">{value}</p>}
      {progress != null && <Progress value={progress} className="mt-3 h-1.5" />}
      <div className="mt-2 flex items-center justify-between gap-2 text-xs text-muted-foreground">
        <span className="truncate">{foot}</span>
        {href && <ArrowUpRight className="h-3.5 w-3.5 shrink-0 opacity-0 transition-opacity group-hover:opacity-100 rtl:-scale-x-100" />}
      </div>
    </Card>
  );
  return href ? <Link to={href} className="group block rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">{body}</Link> : body;
}

function Panel({
  icon: Icon, tone, title, description, action, footer, children, className, flush,
}: {
  icon: LucideIcon; tone: Tone; title: string; description?: string; action?: ReactNode; footer?: ReactNode;
  children: ReactNode; className?: string; flush?: boolean;
}) {
  return (
    <Card className={cn('flex flex-col overflow-hidden shadow-sm', className)}>
      <div className="flex items-start justify-between gap-3 p-5 pb-4">
        <div className="flex min-w-0 items-start gap-3">
          <span className={cn('flex h-8 w-8 shrink-0 items-center justify-center rounded-lg', TONE[tone])}><Icon className="h-4 w-4" /></span>
          <div className="min-w-0">
            <h2 className="text-sm font-semibold leading-8">{title}</h2>
            {description && <p className="-mt-1 text-xs text-muted-foreground">{description}</p>}
          </div>
        </div>
        {action && <div className="shrink-0 pt-1">{action}</div>}
      </div>
      <div className={cn('flex-1', !flush && 'px-5 pb-5')}>{children}</div>
      {footer && <div className="border-t px-5 py-3">{footer}</div>}
    </Card>
  );
}

function PanelLink({ to, children }: { to: string; children: ReactNode }) {
  return (
    <Link to={to} className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline">
      {children}<ArrowUpRight className="h-3.5 w-3.5 rtl:-scale-x-100" />
    </Link>
  );
}

function Figure({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0 px-3 py-2.5 text-center">
      <p className="truncate text-[11px] text-muted-foreground">{label}</p>
      <p className="mt-0.5 text-base font-semibold tabular-nums">{value}</p>
    </div>
  );
}

function SetupTile({ to, icon: Icon, label, value }: { to: string; icon: LucideIcon; label: string; value: string }) {
  return (
    <Link to={to} className="group rounded-xl border bg-muted/30 p-3 transition-colors hover:border-primary/30 hover:bg-primary/5">
      <Icon className="h-4 w-4 text-muted-foreground group-hover:text-primary" />
      <p className="mt-2 text-lg font-semibold tabular-nums">{value}</p>
      <p className="truncate text-[11px] text-muted-foreground">{label}</p>
    </Link>
  );
}

function PerformanceMetric({ label, value, state }: { label: string; value: string; state: 'good' | 'bad' | 'none' }) {
  return (
    <div className="rounded-xl border bg-muted/30 p-3 text-center">
      <p className="line-clamp-2 min-h-[2lh] text-[11px] leading-tight text-muted-foreground">{label}</p>
      <p className={cn('mt-1 text-lg font-bold tabular-nums', state === 'good' ? 'text-emerald-600 dark:text-emerald-400' : state === 'bad' ? 'text-amber-600 dark:text-amber-400' : 'text-foreground')}>{value}</p>
    </div>
  );
}

function SmallMetric({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <dt className="truncate text-[11px] text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 text-sm font-semibold tabular-nums">{value}</dd>
    </div>
  );
}

function EmptyState({ icon: Icon, text, compact = false, positive = false }: { icon: LucideIcon; text: string; compact?: boolean; positive?: boolean }) {
  return (
    <div className={cn('flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed text-center', compact ? 'py-8' : 'h-[260px]')}>
      <span className={cn('flex h-10 w-10 items-center justify-center rounded-full', positive ? TONE.emerald : 'bg-muted text-muted-foreground')}><Icon className="h-5 w-5" /></span>
      <p className="max-w-xs text-sm text-muted-foreground">{text}</p>
    </div>
  );
}

function ListSkeleton() {
  return (
    <div className="space-y-3">
      {Array.from({ length: 4 }).map((_, index) => (
        <div key={index} className="flex items-center gap-3">
          <Skeleton className="h-9 w-9 rounded-full" />
          <div className="flex-1 space-y-1.5"><Skeleton className="h-3.5 w-2/5" /><Skeleton className="h-3 w-3/5" /></div>
        </div>
      ))}
    </div>
  );
}
