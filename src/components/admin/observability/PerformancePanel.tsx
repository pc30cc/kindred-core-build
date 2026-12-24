import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AdminPanel } from '@/components/admin/AdminUi';
import { Badge } from '@/components/ui/badge';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import {
  fetchPerfSummary,
  fetchPerfProcess,
  type PerfRange,
} from '@/lib/admin-perf-api';
import { Activity, Cpu, Gauge, MemoryStick } from 'lucide-react';
import { useTranslation, type TranslationKey } from '@/i18n';
import { isolateLtr } from '@/lib/bidi';

function formatBytes(n: number): string {
  if (!n || n <= 0) return isolateLtr('0 B');
  const units = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return isolateLtr(`${v.toFixed(1)} ${units[i]}`);
}

function latencyTone(ms: number): string {
  if (ms >= 1500) return 'bg-destructive/15 text-destructive';
  if (ms >= 800) return 'bg-warning/15 text-warning';
  return 'bg-primary/10 text-primary';
}

function errorRateTone(rate: number): string {
  if (rate >= 0.05) return 'bg-destructive/15 text-destructive';
  if (rate >= 0.01) return 'bg-warning/15 text-warning';
  return 'bg-muted text-muted-foreground';
}

export default function PerformancePanel() {
  const { t } = useTranslation();
  const [range, setRange] = useState<PerfRange>('1h');

  const summaryQ = useQuery({
    queryKey: ['admin-perf-summary', range],
    queryFn: () => fetchPerfSummary(range),
    refetchInterval: 30_000,
  });

  const processQ = useQuery({
    queryKey: ['admin-perf-process', range],
    queryFn: () => fetchPerfProcess(range),
    refetchInterval: 30_000,
  });

  const rows = summaryQ.data?.rows || [];
  const latest = processQ.data?.latest;

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-2">
        <Tabs value={range} onValueChange={(v) => setRange(v as PerfRange)}>
          <TabsList>
            <TabsTrigger value="1h">{t('admin.observability.ranges.hour' as TranslationKey)}</TabsTrigger>
            <TabsTrigger value="24h">{t('admin.observability.ranges.day' as TranslationKey)}</TabsTrigger>
          </TabsList>
        </Tabs>
      </div>

      <AdminPanel icon={Gauge} tone="sky" title={t('admin.observability.performance.endpointLatency' as TranslationKey, { range })}>
          {summaryQ.isLoading && (
            <p className="text-muted-foreground text-sm">{t('admin.common.loading' as TranslationKey)}</p>
          )}
          {summaryQ.error && (
            <p className="text-destructive text-sm">{t('admin.observability.metrics.loadFailed' as TranslationKey)}</p>
          )}
          {!summaryQ.isLoading && rows.length === 0 && (
            <p className="text-muted-foreground text-sm">
              {t('admin.observability.performance.empty' as TranslationKey)}
            </p>
          )}
          {rows.length > 0 && (
            <Table className="admin-table-cards">
              <TableHeader>
                <TableRow>
                  <TableHead>{t('admin.security.endpoint' as TranslationKey)}</TableHead>
                  <TableHead className="text-end">{t('admin.observability.performance.count' as TranslationKey)}</TableHead>
                  <TableHead className="text-end">p50</TableHead>
                  <TableHead className="text-end">p95</TableHead>
                  <TableHead className="text-end">p99</TableHead>
                  <TableHead className="text-end">{t('admin.observability.performance.max' as TranslationKey)}</TableHead>
                  <TableHead className="text-end">{t('admin.observability.performance.errors' as TranslationKey)}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((r) => (
                  <TableRow key={`${r.route_group}|${r.method}`}>
                    <TableCell data-primary>
                      <div className="flex min-w-0 flex-col">
                        <bdi dir="ltr" className="font-mono text-xs max-md:[overflow-wrap:anywhere]">{r.route_group}</bdi>
                        <span className="text-muted-foreground text-[10px]">{r.method}</span>
                      </div>
                    </TableCell>
                    <TableCell data-label={t('admin.observability.performance.count' as TranslationKey)} className="text-end text-xs">{r.count}</TableCell>
                    <TableCell data-label="p50" className="text-end">
                      <Badge className={latencyTone(r.p50)}>{r.p50} ms</Badge>
                    </TableCell>
                    <TableCell data-label="p95" className="text-end">
                      <Badge className={latencyTone(r.p95)}>{r.p95} ms</Badge>
                    </TableCell>
                    <TableCell data-label="p99" className="text-end">
                      <Badge className={latencyTone(r.p99)}>{r.p99} ms</Badge>
                    </TableCell>
                    <TableCell data-label={t('admin.observability.performance.max' as TranslationKey)} className="text-end text-xs text-muted-foreground">
                      {r.max_ms} ms
                    </TableCell>
                    <TableCell data-label={t('admin.observability.performance.errors' as TranslationKey)} className="text-end">
                      <Badge className={errorRateTone(r.error_rate)}>
                        {r.error_count} ({(r.error_rate * 100).toFixed(2)}%)
                      </Badge>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
              </AdminPanel>

      <AdminPanel icon={Cpu} tone="violet" title={t('admin.observability.performance.processMetrics' as TranslationKey)}>
          {processQ.isLoading && (
            <p className="text-muted-foreground text-sm">{t('admin.common.loading' as TranslationKey)}</p>
          )}
          {!processQ.isLoading && !latest && (
            <p className="text-muted-foreground text-sm">
              {t('admin.observability.performance.noSamples' as TranslationKey)}
            </p>
          )}
          {latest && (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <div className="rounded-md border border-border p-3">
                <div className="text-muted-foreground text-xs flex items-center gap-1">
                  <Cpu className="h-3 w-3" /> {t('admin.system.eventLoopLag' as TranslationKey)}
                </div>
                <div className="text-foreground text-lg font-semibold">
                  {latest.event_loop_lag_ms.toFixed(2)} ms
                </div>
              </div>
              <div className="rounded-md border border-border p-3">
                <div className="text-muted-foreground text-xs flex items-center gap-1">
                  <MemoryStick className="h-3 w-3" /> RSS
                </div>
                <div className="text-foreground text-lg font-semibold">
                  {formatBytes(latest.rss_bytes)}
                </div>
              </div>
              <div className="rounded-md border border-border p-3">
                <div className="text-muted-foreground text-xs">{t('admin.observability.performance.heapUsed' as TranslationKey)}</div>
                <div className="text-foreground text-lg font-semibold">
                  {formatBytes(latest.heap_used_bytes)}{' '}
                  <span className="text-muted-foreground text-xs">
                    / {formatBytes(latest.heap_total_bytes)}
                  </span>
                </div>
              </div>
              <div className="rounded-md border border-border p-3">
                <div className="text-muted-foreground text-xs">{t('admin.system.uptime' as TranslationKey)}</div>
                <div className="text-foreground text-lg font-semibold">
                  {t('admin.observability.performance.duration' as TranslationKey, { hours: Math.floor(latest.uptime_seconds / 3600), minutes: Math.floor((latest.uptime_seconds % 3600) / 60) })}
                </div>
              </div>
            </div>
          )}
          {processQ.data && processQ.data.samples.length > 1 && (
            <p className="text-muted-foreground text-xs mt-3">
              {t('admin.observability.performance.sampleCount' as TranslationKey, { count: processQ.data.samples.length })}
            </p>
          )}
              </AdminPanel>
    </div>
  );
}
