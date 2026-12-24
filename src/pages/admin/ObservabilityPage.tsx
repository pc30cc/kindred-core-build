import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { AdminPageHeader, AdminPanel, AdminTabsList, AdminTabsTrigger } from '@/components/admin/AdminUi';
import {
  Activity, BarChart3, Gauge, Bell, Wand2, Radio, ShieldCheck, ShieldAlert, ListOrdered, X,
} from 'lucide-react';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { fetchMetricsSummary, fetchMetricsEvents } from '@/lib/admin-metrics-api';
import AlertsPanel from '@/components/admin/observability/AlertsPanel';
import PerformancePanel from '@/components/admin/observability/PerformancePanel';
import AutoActionsPanel from '@/components/admin/observability/AutoActionsPanel';
import SystemDegradedBanner from '@/components/admin/observability/SystemDegradedBanner';
import RealtimeControlPanel from '@/components/admin/observability/RealtimeControlPanel';
import EffectivePolicyPanel from '@/components/admin/observability/EffectivePolicyPanel';
import ReliabilityPanel from '@/components/admin/observability/ReliabilityPanel';
import EnforcementPanel from '@/components/admin/observability/EnforcementPanel';
import { useTranslation, type TranslationKey } from '@/i18n';
import { ReadPending } from '@/components/common/ReadPending';
import { pollState } from '@/lib/queryRetry';

type Range = '1h' | '24h' | '7d';

export default function AdminObservabilityPage() {
  const { t } = useTranslation();
  const [range, setRange] = useState<Range>('1h');
  const [filter, setFilter] = useState<string>('');
  const [tab, setTab] = useState<
    'metrics' | 'performance' | 'alerts' | 'auto-actions' | 'realtime-control' | 'reliability' | 'enforcement'
  >('metrics');

  const summaryQ = useQuery({
    queryKey: ['admin-metrics-summary', range],
    queryFn: () => fetchMetricsSummary(range),
    refetchInterval: 30_000,
  });

  const eventsQ = useQuery({
    queryKey: ['admin-metrics-events', filter],
    queryFn: () => fetchMetricsEvents({ metric: filter || undefined, limit: 100 }),
    refetchInterval: 30_000,
  });

  const counts = summaryQ.data?.counts || {};
  const metricNames = Object.keys(counts).sort();

  const k = (key: string) => t(`adminPages.systemMonitor.observability.${key}` as TranslationKey);
  const events = eventsQ.data?.events || [];

  return (
    <div className="space-y-6">
      <AdminPageHeader
        icon={Activity}
        title={t('admin.observability.title' as TranslationKey)}
        description={t('admin.observability.subtitle' as TranslationKey)}
      />
      <SystemDegradedBanner />
      <EffectivePolicyPanel />
      <Tabs
        value={tab}
        className="space-y-4"
        onValueChange={(v) =>
          setTab(
            v as
              | 'metrics'
              | 'performance'
              | 'alerts'
              | 'auto-actions'
              | 'realtime-control'
              | 'reliability'
              | 'enforcement',
          )
        }
      >
        <AdminTabsList>
          <AdminTabsTrigger value="metrics"><BarChart3 className="h-4 w-4" />{t('admin.observability.tabs.metrics' as TranslationKey)}</AdminTabsTrigger>
          <AdminTabsTrigger value="performance"><Gauge className="h-4 w-4" />{t('admin.observability.tabs.performance' as TranslationKey)}</AdminTabsTrigger>
          <AdminTabsTrigger value="alerts"><Bell className="h-4 w-4" />{t('admin.observability.tabs.alerts' as TranslationKey)}</AdminTabsTrigger>
          <AdminTabsTrigger value="auto-actions"><Wand2 className="h-4 w-4" />{t('admin.observability.tabs.autoActions' as TranslationKey)}</AdminTabsTrigger>
          <AdminTabsTrigger value="realtime-control"><Radio className="h-4 w-4" />{t('admin.observability.tabs.realtimeControl' as TranslationKey)}</AdminTabsTrigger>
          <AdminTabsTrigger value="reliability"><ShieldCheck className="h-4 w-4" />{t('admin.observability.tabs.reliability' as TranslationKey)}</AdminTabsTrigger>
          <AdminTabsTrigger value="enforcement"><ShieldAlert className="h-4 w-4" />{t('admin.observability.tabs.enforcement' as TranslationKey)}</AdminTabsTrigger>
        </AdminTabsList>
        <TabsContent value="metrics" className="mt-0 space-y-6">
          <AdminPanel
            icon={BarChart3}
            title={t('admin.observability.metrics.counters' as TranslationKey, { range })}
            description={k('countersHint')}
            action={(
              <Tabs value={range} onValueChange={(v) => setRange(v as Range)}>
                <TabsList className="h-9">
                  <TabsTrigger value="1h">{t('admin.observability.ranges.hour' as TranslationKey)}</TabsTrigger>
                  <TabsTrigger value="24h">{t('admin.observability.ranges.day' as TranslationKey)}</TabsTrigger>
                  <TabsTrigger value="7d">{t('admin.observability.ranges.week' as TranslationKey)}</TabsTrigger>
                </TabsList>
              </Tabs>
            )}
          >
            {!summaryQ.data && <ReadPending query={pollState(summaryQ)} skeleton={<p className="text-muted-foreground text-sm">{t('admin.common.loading' as TranslationKey)}</p>} />}
            {summaryQ.data && metricNames.length === 0 && (
              <p className="text-muted-foreground text-sm">{t('admin.observability.metrics.emptyRange' as TranslationKey)}</p>
            )}
            <div className="grid gap-2 md:grid-cols-2">
              {metricNames.map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setFilter(m === filter ? '' : m)}
                  aria-pressed={filter === m}
                  className={`flex min-w-0 flex-col gap-2 rounded-lg border px-3 py-2.5 text-start transition-colors hover:border-primary/40 hover:bg-primary/5 ${filter === m ? 'border-primary/50 bg-primary/5 ring-1 ring-primary/30' : 'bg-background'}`}
                >
                  <span className="flex min-w-0 items-center justify-between gap-2">
                    <bdi dir="ltr" className="min-w-0 truncate font-mono text-sm text-foreground">{m}</bdi>
                    <span className="flex shrink-0 items-center gap-1.5">
                      {filter === m && (
                        <Badge variant="outline">{t('admin.observability.metrics.filtered' as TranslationKey)}</Badge>
                      )}
                      <Badge className="bg-primary/15 text-primary tabular-nums hover:bg-primary/15">{counts[m].total}</Badge>
                    </span>
                  </span>
                  {Object.keys(counts[m].by_driver).length > 0 && (
                    <span className="flex flex-wrap gap-1">
                      {Object.entries(counts[m].by_driver).map(([d, c]) => (
                        <Badge key={d} variant="outline" className="text-xs font-normal" dir="ltr">
                          {d}: {c}
                        </Badge>
                      ))}
                    </span>
                  )}
                </button>
              ))}
            </div>
          </AdminPanel>

          <AdminPanel
            icon={ListOrdered}
            tone="violet"
            flush
            title={<>{t('admin.observability.metrics.recentEvents' as TranslationKey)} {filter ? <bdi className="font-mono text-sm font-normal text-muted-foreground">· {filter}</bdi> : ''}</>}
            description={k('eventsHint')}
            action={filter ? (
              <Button size="sm" variant="ghost" className="gap-1" onClick={() => setFilter('')}>
                <X className="h-3.5 w-3.5" />
                {t('admin.observability.metrics.clearFilter' as TranslationKey)}
              </Button>
            ) : undefined}
          >
            <Table className="admin-table-cards">
              <TableHeader>
                <TableRow>
                  <TableHead>{t('admin.common.time' as TranslationKey)}</TableHead>
                  <TableHead>{t('admin.observability.metrics.metric' as TranslationKey)}</TableHead>
                  <TableHead>{t('admin.observability.metrics.driver' as TranslationKey)}</TableHead>
                  <TableHead>{t('admin.observability.metrics.source' as TranslationKey)}</TableHead>
                  <TableHead>{t('admin.observability.metrics.tags' as TranslationKey)}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {events.map((e) => (
                  <TableRow key={e.id}>
                    <TableCell data-label={t('admin.common.time' as TranslationKey)} className="text-muted-foreground text-xs whitespace-nowrap tabular-nums">
                      {new Date(e.occurred_at).toLocaleTimeString()}
                    </TableCell>
                    <TableCell data-primary className="font-mono text-xs max-md:[overflow-wrap:anywhere]"><bdi dir="ltr">{e.metric}</bdi></TableCell>
                    <TableCell data-label={t('admin.observability.metrics.driver' as TranslationKey)} className="text-xs">{e.driver || '—'}</TableCell>
                    <TableCell data-label={t('admin.observability.metrics.source' as TranslationKey)} className="text-xs"><bdi>{e.source}</bdi></TableCell>
                    <TableCell data-label={t('admin.observability.metrics.tags' as TranslationKey)} className="text-xs text-muted-foreground md:max-w-[400px] md:truncate max-md:[overflow-wrap:anywhere]">
                      <bdi dir="ltr" className="font-mono">
                        {Object.keys(e.tags || {}).length
                          ? JSON.stringify(e.tags)
                          : '—'}
                      </bdi>
                    </TableCell>
                  </TableRow>
                ))}
                {!eventsQ.data && (
                  <TableRow>
                    <TableCell colSpan={5}><ReadPending query={pollState(eventsQ)} skeleton={<p className="text-muted-foreground text-sm">{t('admin.common.loading' as TranslationKey)}</p>} /></TableCell>
                  </TableRow>
                )}
                {eventsQ.data?.events.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={5} className="py-8 text-center text-muted-foreground text-sm">
                      {t('admin.observability.metrics.noEvents' as TranslationKey)}
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </AdminPanel>
        </TabsContent>
        <TabsContent value="alerts" className="mt-0">
          <AlertsPanel />
        </TabsContent>
        <TabsContent value="performance" className="mt-0">
          <PerformancePanel />
        </TabsContent>
        <TabsContent value="auto-actions" className="mt-0">
          <AutoActionsPanel />
        </TabsContent>
        <TabsContent value="realtime-control" className="mt-0">
          <RealtimeControlPanel />
        </TabsContent>
        <TabsContent value="reliability" className="mt-0">
          <ReliabilityPanel />
        </TabsContent>
        <TabsContent value="enforcement" className="mt-0">
          <EnforcementPanel />
        </TabsContent>
      </Tabs>
    </div>
  );
}
