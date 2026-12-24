import { useQuery } from '@tanstack/react-query';
import { AdminPanel } from '@/components/admin/AdminUi';
import { Activity, BarChart3, HeartPulse, Target } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import {
  fetchSla,
  fetchBusinessMetrics,
  fetchWorkspaceHealth,
  fetchSlos,
  triggerReliabilityRollup,
} from '@/lib/admin-reliability-api';
import { useState } from 'react';
import { useToast } from '@/hooks/use-toast';
import { useTranslation, type TranslationKey } from '@/i18n';
import { ReadPending } from '@/components/common/ReadPending';
import { pollState } from '@/lib/queryRetry';

function fmtPct(v: number | null | undefined, locale: string) {
  if (v == null || !Number.isFinite(v)) return '—';
  return `${v.toLocaleString(locale, { maximumFractionDigits: 2 })}%`;
}
function fmtNum(v: number | null | undefined, locale: string, digits = 1) {
  if (v == null || !Number.isFinite(v)) return '—';
  return Number(v).toLocaleString(locale, { maximumFractionDigits: digits });
}
function fmtSecs(
  v: number | null | undefined,
  locale: string,
  units: { second: string; minute: string; hour: string },
) {
  if (v == null || !Number.isFinite(v)) return '—';
  if (v < 60) return `${v.toLocaleString(locale, { maximumFractionDigits: 1 })} ${units.second}`;
  if (v < 3600) return `${(v / 60).toLocaleString(locale, { maximumFractionDigits: 1 })} ${units.minute}`;
  return `${(v / 3600).toLocaleString(locale, { maximumFractionDigits: 1 })} ${units.hour}`;
}
function stateColor(s: string) {
  if (s === 'healthy') return 'bg-success/20 text-success';
  if (s === 'warning') return 'bg-warning/20 text-warning';
  return 'bg-destructive/20 text-destructive';
}

export default function ReliabilityPanel() {
  const [range] = useState<'24h' | '7d'>('24h');
  const { toast } = useToast();
  const { t, locale } = useTranslation();
  const units = {
    second: t('admin.observability.reliability.units.second' as TranslationKey),
    minute: t('admin.observability.reliability.units.minute' as TranslationKey),
    hour: t('admin.observability.reliability.units.hour' as TranslationKey),
  };

  const slaQ = useQuery({ queryKey: ['admin-sla', range], queryFn: () => fetchSla(range), refetchInterval: 60_000 });
  const bizQ = useQuery({
    queryKey: ['admin-business', range],
    queryFn: () => fetchBusinessMetrics(range),
    refetchInterval: 60_000,
  });
  const healthQ = useQuery({
    queryKey: ['admin-workspace-health'],
    queryFn: () => fetchWorkspaceHealth(),
    refetchInterval: 60_000,
  });
  const slosQ = useQuery({ queryKey: ['admin-slos'], queryFn: () => fetchSlos(), refetchInterval: 120_000 });

  const sla = slaQ.data?.summary;
  const biz = bizQ.data?.summary;

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <p className="text-sm text-muted-foreground">{t('admin.observability.reliability.description' as TranslationKey)}</p>
        <Button
          size="sm"
          variant="outline"
          onClick={async () => {
            try {
              await triggerReliabilityRollup();
              toast({ title: t('admin.observability.reliability.rollupTriggered' as TranslationKey) });
            } catch (e) {
              toast({
                title: t('admin.observability.reliability.rollupFailed' as TranslationKey),
                description: e instanceof Error ? e.message : String(e),
                variant: 'destructive',
              });
            }
            // One of the two rollups may have run even when the other failed.
            slaQ.refetch();
            bizQ.refetch();
            healthQ.refetch();
          }}
        >
          {t('admin.observability.reliability.runRollup' as TranslationKey)}
        </Button>
      </div>

      {/* SLA */}
      <AdminPanel icon={HeartPulse} tone="success" title={<>{t('admin.observability.reliability.platformSla' as TranslationKey)} · {t('admin.observability.ranges.day' as TranslationKey)}</>}>
          {!slaQ.data && <ReadPending query={pollState(slaQ)} skeleton={<p className="text-muted-foreground text-sm">{t('admin.common.loading' as TranslationKey)}</p>} />}
          {sla && (
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              <Stat label={t('admin.observability.reliability.uptime' as TranslationKey)} value={fmtPct(sla.uptime_pct, locale)} />
              <Stat
                label={t('admin.observability.reliability.realtimeAvailability' as TranslationKey)}
                value={fmtPct(sla.realtime_availability_pct, locale)}
              />
              <Stat
                label={t('admin.observability.reliability.degradedMinutes' as TranslationKey)}
                value={fmtNum(sla.degraded_minutes, locale)}
              />
              <Stat
                label={t('admin.observability.reliability.forcedPollingMinutes' as TranslationKey)}
                value={fmtNum(sla.forced_polling_minutes, locale)}
              />
              <Stat
                label={t('admin.observability.reliability.criticalAlerts' as TranslationKey)}
                value={sla.critical_alert_count.toLocaleString(locale)}
              />
              <Stat
                label={t('admin.observability.reliability.warningAlerts' as TranslationKey)}
                value={sla.warn_alert_count.toLocaleString(locale)}
              />
              <Stat
                label={t('admin.observability.reliability.failovers' as TranslationKey)}
                value={sla.failover_count.toLocaleString(locale)}
              />
              <Stat
                label={t('admin.observability.reliability.meanRecovery' as TranslationKey)}
                value={fmtSecs(sla.mean_failover_recovery_seconds, locale, units)}
              />
            </div>
          )}
              </AdminPanel>

      {/* Business metrics */}
      <AdminPanel icon={BarChart3} tone="sky" title={<>{t('admin.observability.reliability.businessKpis' as TranslationKey)} · {t('admin.observability.ranges.day' as TranslationKey)}</>}>
          {!bizQ.data && <ReadPending query={pollState(bizQ)} skeleton={<p className="text-muted-foreground text-sm">{t('admin.common.loading' as TranslationKey)}</p>} />}
          {biz && (
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              <Stat
                label={t('admin.observability.reliability.newConversations' as TranslationKey)}
                value={biz.new_conversations.toLocaleString(locale)}
              />
              <Stat
                label={t('admin.observability.reliability.resolved' as TranslationKey)}
                value={biz.resolved_conversations.toLocaleString(locale)}
              />
              <Stat
                label={t('admin.observability.reliability.unanswered' as TranslationKey)}
                value={biz.unanswered_conversations.toLocaleString(locale)}
              />
              <Stat
                label={t('admin.observability.reliability.staleOpen' as TranslationKey)}
                value={biz.stale_open_conversations.toLocaleString(locale)}
              />
              <Stat
                label={t('admin.observability.reliability.messagesSent' as TranslationKey)}
                value={biz.messages_sent.toLocaleString(locale)}
              />
              <Stat
                label={t('admin.observability.reliability.frtP50' as TranslationKey)}
                value={fmtSecs(biz.avg_first_response_p50, locale, units)}
              />
              <Stat
                label={t('admin.observability.reliability.frtP95' as TranslationKey)}
                value={fmtSecs(biz.avg_first_response_p95, locale, units)}
              />
              <Stat
                label={t('admin.observability.reliability.avgResolution' as TranslationKey)}
                value={fmtSecs(biz.avg_resolution_seconds, locale, units)}
              />
            </div>
          )}
              </AdminPanel>

      {/* Workspace Health */}
      <AdminPanel icon={Activity} tone="violet" title={t('admin.observability.reliability.workspaceHealth' as TranslationKey)}>
        <div className="space-y-3">
          {!healthQ.data && <ReadPending query={pollState(healthQ)} skeleton={<p className="text-muted-foreground text-sm">{t('admin.common.loading' as TranslationKey)}</p>} />}
          {healthQ.data && (
            <>
              <div className="flex items-center gap-2">
                <Badge className="bg-success/20 text-success">
                  {t('admin.observability.reliability.healthyCount' as TranslationKey, { count: healthQ.data.counts.healthy })}
                </Badge>
                <Badge className="bg-warning/20 text-warning">
                  {t('admin.observability.reliability.warningCount' as TranslationKey, { count: healthQ.data.counts.warning })}
                </Badge>
                <Badge className="bg-destructive/20 text-destructive">
                  {t('admin.observability.reliability.atRiskCount' as TranslationKey, { count: healthQ.data.counts.at_risk })}
                </Badge>
                <span className="text-xs text-muted-foreground ms-auto">
                  {t('admin.observability.reliability.trackedWorkspaces' as TranslationKey, { count: healthQ.data.total })}
                </span>
              </div>
              {healthQ.data.at_risk.length > 0 ? (
                <Table className="admin-table-cards">
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t('admin.observability.reliability.workspace' as TranslationKey)}</TableHead>
                      <TableHead>{t('admin.observability.reliability.score' as TranslationKey)}</TableHead>
                      <TableHead>{t('admin.observability.reliability.state' as TranslationKey)}</TableHead>
                      <TableHead>{t('admin.observability.reliability.captured' as TranslationKey)}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {healthQ.data.at_risk.map((w) => (
                      <TableRow key={w.id}>
                        <TableCell data-primary className="font-mono text-xs max-md:[overflow-wrap:anywhere]">{w.workspace_id}</TableCell>
                        <TableCell data-label={t('admin.observability.reliability.score' as TranslationKey)}>{w.health_score}</TableCell>
                        <TableCell data-label={t('admin.observability.reliability.state' as TranslationKey)}>
                          <Badge className={stateColor(w.state)}>
                            {t(`admin.observability.reliability.states.${w.state}` as TranslationKey)}
                          </Badge>
                        </TableCell>
                        <TableCell data-label={t('admin.observability.reliability.captured' as TranslationKey)} className="text-xs text-muted-foreground">
                          {new Date(w.captured_at).toLocaleString(locale)}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              ) : (
                <p className="text-muted-foreground text-sm">
                  {t('admin.observability.reliability.allHealthy' as TranslationKey)}
                </p>
              )}
            </>
          )}
                </div>
      </AdminPanel>

      {/* SLOs */}
      <AdminPanel icon={Target} title={t('admin.observability.reliability.slos' as TranslationKey)}>
          {!slosQ.data && <ReadPending query={pollState(slosQ)} skeleton={<p className="text-muted-foreground text-sm">{t('admin.common.loading' as TranslationKey)}</p>} />}
          {slosQ.data && (
            <Table className="admin-table-cards">
              <TableHeader>
                <TableRow>
                  <TableHead>SLO</TableHead>
                  <TableHead>{t('admin.observability.reliability.scope' as TranslationKey)}</TableHead>
                  <TableHead>{t('admin.observability.reliability.target' as TranslationKey)}</TableHead>
                  <TableHead>{t('admin.observability.reliability.window' as TranslationKey)}</TableHead>
                  <TableHead>{t('admin.observability.reliability.enabled' as TranslationKey)}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {slosQ.data.slos.map((s) => (
                  <TableRow key={s.id}>
                    <TableCell data-primary>
                      <div className="flex min-w-0 flex-col">
                        <span className="font-medium text-foreground text-sm">{s.title}</span>
                        <bdi className="text-xs text-muted-foreground font-mono max-md:[overflow-wrap:anywhere]">{s.slug}</bdi>
                      </div>
                    </TableCell>
                    <TableCell data-label={t('admin.observability.reliability.scope' as TranslationKey)} className="text-xs">{s.scope_type}</TableCell>
                    <TableCell data-label={t('admin.observability.reliability.target' as TranslationKey)} className="text-xs">
                      {s.target_type === 'min' ? '≥' : '≤'} {s.target_value}
                    </TableCell>
                    <TableCell data-label={t('admin.observability.reliability.window' as TranslationKey)} className="text-xs">
                      {Math.round(s.window_seconds / 3600).toLocaleString(locale)} {units.hour}
                    </TableCell>
                    <TableCell data-label={t('admin.observability.reliability.enabled' as TranslationKey)}>
                      <Badge variant={s.enabled ? 'default' : 'outline'}>
                        {s.enabled
                          ? t('admin.observability.reliability.on' as TranslationKey)
                          : t('admin.observability.reliability.off' as TranslationKey)}
                      </Badge>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
              </AdminPanel>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-md border border-border px-3 py-2">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="text-foreground font-medium">{value}</div>
    </div>
  );
}
