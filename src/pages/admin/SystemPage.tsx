import type { ReactNode } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { AdminPageHeader, AdminPanel, StatTile, StatusPill } from '@/components/admin/AdminUi';
import { useAdminRuntimeConfig } from '@/hooks/useAdmin';
import {
  CheckCircle, Activity, AlertTriangle, AlertOctagon, Gauge, Shield, Server, ArrowUpRight, Clock,
  Repeat, Siren, HeartPulse, Settings2, Radio,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { fetchMetricsSummary } from '@/lib/admin-metrics-api';
import { fetchActiveAlerts, type ActiveAlert } from '@/lib/admin-alerts-api';
import { fetchPerfSummary, fetchPerfProcess } from '@/lib/admin-perf-api';
import {
  fetchActiveAutoActions,
  type ActiveAutoAction,
} from '@/lib/admin-auto-actions-api';
import SystemDegradedBanner from '@/components/admin/observability/SystemDegradedBanner';
import EffectivePolicyPanel from '@/components/admin/observability/EffectivePolicyPanel';
import { fetchSla, fetchWorkspaceHealth } from '@/lib/admin-reliability-api';
import { useTranslation, type TranslationKey } from '@/i18n';

export default function AdminSystemPage() {
  const { t } = useTranslation();
  const { data: config } = useAdminRuntimeConfig();
  const summary = useQuery({
    queryKey: ['admin-metrics-summary', '1h'],
    queryFn: () => fetchMetricsSummary('1h'),
    refetchInterval: 60_000,
  });
  const activeAlertsQ = useQuery({
    queryKey: ['admin-alerts-active'],
    queryFn: () => fetchActiveAlerts(),
    refetchInterval: 30_000,
  });
  const activeActionsQ = useQuery({
    queryKey: ['admin-auto-action-active'],
    queryFn: () => fetchActiveAutoActions(),
    refetchInterval: 30_000,
  });
  const perfSummaryQ = useQuery({
    queryKey: ['admin-perf-summary', '1h'],
    queryFn: () => fetchPerfSummary('1h'),
    refetchInterval: 60_000,
  });
  const perfProcessQ = useQuery({
    queryKey: ['admin-perf-process', '1h'],
    queryFn: () => fetchPerfProcess('1h'),
    refetchInterval: 60_000,
  });
  const slaQ = useQuery({
    queryKey: ['admin-sla', '24h'],
    queryFn: () => fetchSla('24h'),
    refetchInterval: 120_000,
  });
  const healthQ = useQuery({
    queryKey: ['admin-workspace-health'],
    queryFn: () => fetchWorkspaceHealth(),
    refetchInterval: 120_000,
  });
  const counts = summary.data?.counts || {};
  const summaryRows = [
    { metric: 'realtime.token_minted', label: t('admin.system.metrics.tokens') },
    { metric: 'realtime.channel_ownership_reject', label: t('admin.system.metrics.rejects') },
    { metric: 'widget.typing_rate_limited', label: t('admin.system.metrics.typing') },
    { metric: 'realtime.fallback_engaged', label: t('admin.system.metrics.polling') },
  ];

  const activeAlerts = (activeAlertsQ.data?.active || []).slice(0, 3);
  const hasCritical = activeAlerts.some((a) => a.severity === 'critical');
  const activeActions = (activeActionsQ.data?.active || []).slice(0, 3);

  const perfRows = (perfSummaryQ.data?.rows || []).slice(0, 4);
  const perfLatest = perfProcessQ.data?.latest;
  const fmtBytes = (n: number) => {
    if (!n) return '0';
    const u = ['B', 'KB', 'MB', 'GB'];
    let i = 0;
    let v = n;
    while (v >= 1024 && i < u.length - 1) {
      v /= 1024;
      i += 1;
    }
    return `${v.toFixed(1)} ${u[i]}`;
  };

  const k = (key: string) => t(`adminPages.systemMonitor.system.${key}` as TranslationKey);
  const sla = slaQ.data?.summary;

  return (
    <div className="space-y-6">
      <AdminPageHeader
        icon={Server}
        title={t('admin.system.title')}
        description={k('description')}
        actions={(
          <Button asChild variant="outline" size="sm" className="gap-1.5">
            <Link to="/admin/observability">
              <Activity className="h-4 w-4" />
              {k('openMonitoring')}
            </Link>
          </Button>
        )}
      />
      <SystemDegradedBanner />

      {activeAlerts.length > 0 && (
        <AdminPanel
          icon={hasCritical ? AlertOctagon : AlertTriangle}
          tone={hasCritical ? 'danger' : 'warning'}
          className={hasCritical ? 'border-destructive/40' : 'border-warning/40'}
          title={t('admin.system.activeAlerts', { count: activeAlertsQ.data?.active.length ?? 0 })}
          action={<PanelLink to="/admin/observability">{t('admin.system.viewAll')}</PanelLink>}
        >
          <ul className="space-y-2">
            {activeAlerts.map((a: ActiveAlert) => (
              <li
                key={a.id}
                className="flex flex-col gap-1.5 rounded-lg border bg-muted/30 px-3 py-2 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <StatusPill tone={a.severity === 'critical' ? 'danger' : 'warning'}>{a.severity}</StatusPill>
                  <bdi className="min-w-0 truncate font-mono text-xs text-foreground">{a.rule_slug}</bdi>
                </div>
                <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
                  {a.metric_value != null && a.threshold_value != null && (
                    <span dir="ltr" className="tabular-nums">
                      {a.metric_value} / {a.threshold_value}
                    </span>
                  )}
                  <span className="tabular-nums">{new Date(a.fired_at).toLocaleTimeString()}</span>
                </div>
              </li>
            ))}
          </ul>
        </AdminPanel>
      )}

      {activeActions.length > 0 && (
        <AdminPanel
          icon={Shield}
          tone="warning"
          className="border-warning/40"
          title={t('admin.system.activeActions', { count: activeActionsQ.data?.active.length ?? 0 })}
          action={<PanelLink to="/admin/observability">{t('admin.system.manage')}</PanelLink>}
        >
          <ul className="space-y-2">
            {activeActions.map((a: ActiveAutoAction) => (
              <li
                key={a.id}
                className="flex flex-col gap-1.5 rounded-lg border bg-muted/30 px-3 py-2 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <StatusPill tone="warning">{a.action_type}</StatusPill>
                  <bdi className="min-w-0 truncate font-mono text-xs text-foreground">{a.action_slug}</bdi>
                </div>
                <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
                  <span>{t('admin.system.trigger')}: <bdi className="font-mono">{a.trigger_rule_slug || 'any-critical'}</bdi></span>
                  <span>{t('admin.system.expires')} {new Date(a.expires_at).toLocaleTimeString()}</span>
                </div>
              </li>
            ))}
          </ul>
        </AdminPanel>
      )}

      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <StatTile
          icon={HeartPulse}
          tone="success"
          label={t('admin.system.uptime')}
          value={sla?.uptime_pct != null ? <bdi>{`${sla.uptime_pct.toFixed(2)}%`}</bdi> : '—'}
          hint={k('reliabilityHint')}
          loading={slaQ.isLoading}
        />
        <StatTile
          icon={Clock}
          tone="warning"
          label={t('admin.system.degradedMinutes')}
          value={sla?.degraded_minutes?.toFixed(1) ?? '—'}
          hint={k('reliabilityHint')}
          loading={slaQ.isLoading}
        />
        <StatTile
          icon={Repeat}
          tone="sky"
          label={t('admin.system.failovers')}
          value={sla?.failover_count ?? '—'}
          hint={k('reliabilityHint')}
          loading={slaQ.isLoading}
        />
        <StatTile
          icon={Siren}
          tone="danger"
          label={t('admin.system.criticalAlerts')}
          value={sla?.critical_alert_count ?? '—'}
          hint={k('reliabilityHint')}
          loading={slaQ.isLoading}
        />
      </div>

      <AdminPanel
        icon={Activity}
        tone="violet"
        title={t('admin.system.workspaceHealth')}
        description={k('workspaceHealthHint')}
        action={<PanelLink to="/admin/observability">{t('admin.system.drillDown')}</PanelLink>}
      >
        <div className="grid grid-cols-3 gap-2 sm:gap-3">
          <HealthCount tone="success" label={t('admin.common.healthy')} value={healthQ.data?.counts.healthy ?? 0} />
          <HealthCount tone="warning" label={t('admin.system.warning')} value={healthQ.data?.counts.warning ?? 0} />
          <HealthCount tone="danger" label={t('admin.system.atRisk')} value={healthQ.data?.counts.at_risk ?? 0} />
        </div>
      </AdminPanel>

      <EffectivePolicyPanel />

      <div className="grid gap-4 lg:grid-cols-2">
        <AdminPanel icon={CheckCircle} tone="success" title={t('admin.system.health.title')} description={k('healthHint')}>
          <ul className="divide-y">
            {(['database', 'auth', 'realtime', 'storage', 'edge'] as const).map(s => (
              <li key={s} className="flex items-center justify-between gap-3 py-2.5 first:pt-0 last:pb-0">
                <span className="text-sm text-foreground">{t(`admin.system.health.${s}` as const)}</span>
                <StatusPill tone="success" icon={CheckCircle}>{t('admin.common.healthy')}</StatusPill>
              </li>
            ))}
          </ul>
        </AdminPanel>

        <AdminPanel
          icon={Radio}
          title={t('admin.system.realtimeHour')}
          description={k('realtimeHint')}
          action={<PanelLink to="/admin/observability">{t('admin.system.drillDown')}</PanelLink>}
        >
          {summary.isLoading && (
            <p className="text-muted-foreground text-sm">{t('admin.common.loading')}</p>
          )}
          {summary.error && !summary.isLoading && (
            <p className="text-destructive text-sm">{t('admin.system.metricsUnavailable')}</p>
          )}
          {!summary.isLoading && !summary.error && (
            <ul className="divide-y">
              {summaryRows.map((r) => (
                <li key={r.metric} className="flex items-center justify-between gap-3 py-2.5 first:pt-0 last:pb-0">
                  <span className="min-w-0 text-sm text-foreground">{r.label}</span>
                  <Badge variant="secondary" className="shrink-0 tabular-nums">{counts[r.metric]?.total ?? 0}</Badge>
                </li>
              ))}
            </ul>
          )}
        </AdminPanel>

        <AdminPanel
          icon={Gauge}
          tone="sky"
          title={t('admin.system.performanceHour')}
          description={k('performanceHint')}
          action={<PanelLink to="/admin/observability">{t('admin.system.drillDown')}</PanelLink>}
          footer={perfLatest ? (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
              <span>{t('admin.system.eventLoopLag')} <bdi className="font-medium text-foreground tabular-nums">{perfLatest.event_loop_lag_ms.toFixed(2)}ms</bdi></span>
              <span>RSS <bdi className="font-medium text-foreground tabular-nums">{fmtBytes(perfLatest.rss_bytes)}</bdi></span>
              <span>{t('admin.system.heap')} <bdi className="font-medium text-foreground tabular-nums">{fmtBytes(perfLatest.heap_used_bytes)}</bdi></span>
            </div>
          ) : undefined}
        >
          {perfSummaryQ.isLoading && (
            <p className="text-muted-foreground text-sm">{t('admin.common.loading')}</p>
          )}
          {(perfSummaryQ.error || perfProcessQ.error) && !perfSummaryQ.isLoading && (
            <p className="text-destructive text-sm">{t('admin.system.performanceUnavailable')}</p>
          )}
          {!perfSummaryQ.isLoading && !perfSummaryQ.error && !perfProcessQ.error && perfRows.length === 0 && (
            <p className="text-muted-foreground text-sm">{t('admin.system.noPerformance')}</p>
          )}
          {!perfSummaryQ.error && !perfProcessQ.error && perfRows.length > 0 && (
            <ul className="divide-y">
              {perfRows.map((r) => (
                <li key={`${r.route_group}|${r.method}`} className="flex items-center justify-between gap-3 py-2.5 first:pt-0 last:pb-0">
                  <bdi className="min-w-0 truncate font-mono text-xs text-foreground" dir="ltr">{r.route_group}</bdi>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <Badge variant="secondary" className="text-xs tabular-nums" title={k('requests')}>{r.count}</Badge>
                    <Badge variant="outline" className="text-xs tabular-nums" dir="ltr">p95 {r.p95}ms</Badge>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </AdminPanel>

        <AdminPanel icon={Settings2} tone="neutral" title={t('admin.system.runtimeConfig')} description={k('runtimeHint')}>
          {config?.length === 0 && <p className="text-muted-foreground text-sm">{t('admin.system.noRuntimeConfig')}</p>}
          {/* The server leaves every credential out of these values and
              lists it in secretKeysSet: what is set shows, never its value. */}
          <ul className="divide-y">
            {config?.map(c => (
              <li key={c.key} className="flex flex-col gap-1 py-2.5 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
                <bdi className="min-w-0 font-mono text-sm text-foreground [overflow-wrap:anywhere]">{c.key}</bdi>
                <span className="flex min-w-0 items-center gap-1.5">
                  <span dir="ltr" className="min-w-0 truncate font-mono text-xs text-muted-foreground sm:max-w-[220px]">
                    {JSON.stringify(c.value)}
                  </span>
                  {Array.isArray(c.secretKeysSet) && c.secretKeysSet.length > 0 && (
                    <Badge variant="outline" className="text-[10px] shrink-0">
                      {t('admin.system.secretsHidden', { count: c.secretKeysSet.length })}
                    </Badge>
                  )}
                </span>
              </li>
            ))}
          </ul>
        </AdminPanel>
      </div>
    </div>
  );
}

function PanelLink({ to, children }: { to: string; children: ReactNode }) {
  return (
    <Link to={to} className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline">
      {children}<ArrowUpRight className="h-3.5 w-3.5 rtl:-scale-x-100" />
    </Link>
  );
}

const HEALTH_TONE = {
  success: 'border-success/30 bg-success/5 text-success',
  warning: 'border-warning/30 bg-warning/5 text-warning',
  danger: 'border-destructive/30 bg-destructive/5 text-destructive',
} as const;

function HealthCount({ tone, label, value }: { tone: keyof typeof HEALTH_TONE; label: string; value: number }) {
  return (
    <div className={`min-w-0 rounded-xl border px-3 py-2.5 ${HEALTH_TONE[tone]}`}>
      <div className="truncate text-xs font-medium">{label}</div>
      <div className="text-xl font-bold tabular-nums text-foreground">{value}</div>
    </div>
  );
}
